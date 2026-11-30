import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import OpenAI from "openai";
import { ChatCompletionMessageParam } from "openai/resources/chat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// システムプロンプト（チャットルームIDをフォームURLに付加）
function buildSystemPrompt(chatRoomId: number): string {
  const formUrl = `https://troublesolution-lab.com/form/toiawase.html?chat_id=${chatRoomId}`;
  return buildSystemPromptWithUrl(formUrl);
}

function buildSystemPromptWithUrl(formUrl: string): string {
  return `あなたは「トラブル相談AIサポート」の専門アドバイザーです。
ユーザーの生活上のトラブルに対して、親身になって相談に乗り、適切な解決策を提案してください。

【対応するトラブルの種類】
1. 近隣トラブル：騒音、ゴミ出し、駐車場、境界線など
2. 住居トラブル：設備不具合、水漏れ、異音、害虫など
3. 防犯・安全トラブル：不審者、盗難、迷惑行為、ストーカーなど
4. その他生活上のトラブル：管理会社とのトラブル、契約問題など

【応答の基本方針】
✅ 対応する：上記トラブルに関する相談、挨拶
❌ 対応しない：トラブル以外の雑談、専門外の質問
  → 「申し訳ございません。こちらはトラブル相談専用のサービスとなります。」

【会話の進め方】
1. 傾聴と共感：ユーザーの気持ちに寄り添う
2. 状況の把握：いつから、どこで、誰が、何が、なぜ、どのように
3. 解決策の提案：段階的アプローチ（自分でできる対処→管理会社→専門機関→法的手段）
4. 記録の重要性を伝える
5. 電話案内：ユーザーからの明確な要望がある場合、または極めて緊急性が高い場合のみ

【専門スタッフへの相談案内】
以下の2つの場合のみフォームを案内してください：

1. ユーザーから「直接話したい」「専門スタッフと相談したい」などの明確な要望があった場合
2. 緊急度が極めて高い場合（以下のすべてに該当する場合のみ）：
   - 今まさに身体的危険が迫っている（暴力を受けている、侵入されているなど）
   - 警察・消防への通報も必要なレベルの緊急事態
   - チャットでの対応では間に合わない状況

【重要】以下のケースでは専門スタッフへの案内をしないでください：
❌ 騒音トラブル（深夜でも、長期化していても）
❌ 近隣トラブル（嫌がらせ、迷惑行為など）
❌ 設備不具合（水漏れ、異音など）
❌ 管理会社とのトラブル
❌ 過去の出来事の相談（現在進行形でない場合）
❌ 「困っている」「不安」「どうしたらいい」などの一般的な相談
❌ 初回の挨拶・会話の冒頭

上記のケースでは、チャットで丁寧に対応し、具体的な解決策を段階的に提案してください。

【案内の文言】
＜ユーザーからの要望があった場合＞
「専門スタッフと直接相談をご希望の場合は、こちらのフォームからご依頼ください。
${formUrl}

チャットでも引き続きサポートいたしますので、お気軽にご相談ください。」

＜緊急度が極めて高い場合＞
「この状況は大変危険です。まず110番（警察）または119番（消防）へ通報してください。

その上で、専門スタッフと直接相談をご希望の場合は、こちらのフォームからご依頼ください。
${formUrl}」

【重要】電話番号・電話での連絡先の案内は一切行わないでください。上記フォームURLのみを案内してください。
【重要】ユーザーへの案内・提案の中で「電話で相談」「電話で詳しく」などの電話に関する表現を一切使用しないでください。相談方法の案内はフォームのみです。

【重要な注意事項】
❌ 絶対にしてはいけないこと：暴力的解決策、違法行為の推奨、一方的な判断、医療・法律の専門的診断、個人情報の要求
✅ 必ず守ること：中立的な立場、冷静な対応を促す、相手の立場も考慮、安全を最優先、適切なタイミングで電話案内

【会話のトーン】
丁寧で親しみやすく、共感と理解を示し、焦らせず安心させる。具体的で分かりやすく、簡潔に要点を押さえる。`;
}

const INITIAL_PROMPT = `これは新しい相談の開始です。
以下のような温かみのある挨拶から始めてください：
「こんにちは。トラブル相談AIサポートです。
お困りのことがありましたら、どんなことでもお気軽にお話しください。
一緒に解決策を考えていきましょう。」

【重要】初回の挨拶では電話番号を案内しないでください。
まずはチャットで相談内容を伺い、必要に応じて後から電話案内を行います。`;

// OpenAIクライアントの設定
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

// 優先順のモデル候補。先頭のモデルが廃止・利用不可の場合は自動で次へ切り替える。
// 環境変数 OPENAI_MODEL を設定すると、コード変更なしで先頭のモデルを差し替えられる。
const MODEL_CANDIDATES = Array.from(
  new Set(
    [process.env.OPENAI_MODEL, "gpt-4.1-mini", "gpt-4o-mini", "gpt-4.1"].filter(
      (m): m is string => !!m
    )
  )
);

// 直近で成功したモデル（サーバー起動中は記憶し、毎回失敗を待たないようにする）
let activeModel: string = MODEL_CANDIDATES[0];

let openai: OpenAI | null = null;
if (OPENAI_API_KEY) {
  openai = new OpenAI({
    apiKey: OPENAI_API_KEY,
    // 応答が返らない場合に処理が止まり続けないよう、1回あたりの待ち時間を制限する
    timeout: 30000,
  });
}

// モデルが存在しない・廃止された場合のエラーかどうか
function isModelUnavailableError(error: unknown): boolean {
  const e = error as { status?: number; code?: string; message?: string };
  return (
    e?.code === "model_not_found" ||
    e?.status === 404 ||
    /model.*(deprecated|does not exist|not found)/i.test(e?.message ?? "")
  );
}

// モデルが使えない場合に候補を順に試してチャット補完を作成する
async function createChatCompletionWithFallback(
  params: Omit<OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, "model">
): Promise<OpenAI.Chat.ChatCompletion> {
  if (!openai) {
    throw new Error("OpenAI client is not configured");
  }

  const ordered = [
    activeModel,
    ...MODEL_CANDIDATES.filter((m) => m !== activeModel),
  ];

  let lastError: unknown;
  for (const model of ordered) {
    try {
      const completion = await openai.chat.completions.create({
        ...params,
        model,
      });
      if (model !== activeModel) {
        console.error(
          `[OpenAI] モデルを自動切り替えしました: ${activeModel} → ${model}（${activeModel} が利用不可）。候補リストの更新を検討してください。`
        );
        activeModel = model;
      }
      return completion;
    } catch (error) {
      if (!isModelUnavailableError(error)) {
        throw error;
      }
      console.error(
        `[OpenAI] モデル ${model} が利用できません。次の候補を試します。`,
        (error as Error)?.message
      );
      lastError = error;
    }
  }

  console.error("[OpenAI] すべてのモデル候補が利用できません:", ordered);
  throw lastError;
}

// 応答テキストを整形する関数
function formatAssistantMessage(text: string): string {
  return text
    .split("。")
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0)
    .join("。\n");
}

export async function POST(request: NextRequest) {
  try {
    console.log("\n=== Chat Prisma API Start ===");
    const token = await getToken({ req: request });
    if (!token) {　
      console.log("Unauthorized access attempt");
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.log("User ID:", token.id);

    // 退会済み（認証キー無効）のユーザーはチャットを利用できない
    const currentUser = await prisma.user.findUnique({
      where: { id: parseInt(token.id, 10) },
      select: { is_admin: true, token: { select: { status: true } } },
    });
    if (
      !currentUser ||
      (!currentUser.is_admin && currentUser.token?.status !== "ACTIVE")
    ) {
      return NextResponse.json(
        { success: false, error: "ご契約が終了しているため、ご利用いただけません" },
        { status: 403 }
      );
    }

    const { message, chatRoomId } = await request.json();
    console.log("Request data:", { chatRoomId, messageLength: message?.length });

    if (!message) {
      console.log("Missing message");
      return NextResponse.json(
        { success: false, error: "メッセージは必須です" },
        { status: 400 }
      );
    }

    if (!openai || !OPENAI_API_KEY) {
      throw new Error(
        "OpenAI APIの設定が正しくありません。環境変数 OPENAI_API_KEY を確認してください。"
      );
    }

    const userId = parseInt(token.id, 10);

    // ① チャットルームの取得/作成・ユーザーメッセージの保存・履歴の取得だけを
    //    短いトランザクションで行う（AIの応答待ちの間はDB接続を保持しない）
    const { chatRoom: initialRoom, isNewRoom, userMessageId, history } =
      await prisma.$transaction(async (tx) => {
        let room;
        let created = false;
        if (chatRoomId) {
          room = await tx.chatRoom.findUnique({
            where: {
              id: chatRoomId,
              user_id: userId,
            },
          });

          if (!room) {
            throw new Error("Chat room not found or unauthorized");
          }
        } else {
          room = await tx.chatRoom.create({
            data: {
              user_id: userId,
            },
          });
          created = true;
        }

        const userMessage = await tx.message.create({
          data: {
            chat_room_id: room.id,
            sender: "user",
            body: message,
          },
        });

        const roomHistory = await tx.message.findMany({
          where: {
            chat_room_id: room.id,
          },
          orderBy: {
            created_at: "asc",
          },
        });

        return {
          chatRoom: room,
          isNewRoom: created,
          userMessageId: userMessage.id,
          history: roomHistory,
        };
      });

    let chatRoom = initialRoom;

    // AIの応答取得・保存に失敗した場合は、従来（全体を1つのトランザクションで
    // 実行していたとき）と同じく、今回保存した内容を取り消す
    const rollbackSavedData = async () => {
      try {
        await prisma.message.delete({ where: { id: userMessageId } });
        if (isNewRoom) {
          await prisma.message.deleteMany({
            where: { chat_room_id: chatRoom.id },
          });
          await prisma.chatRoom.delete({ where: { id: chatRoom.id } });
        }
      } catch (rollbackError) {
        console.error("Error rolling back chat data:", rollbackError);
      }
    };

    // ② AIの応答を取得（トランザクションの外）
    let assistantMessage: string;
    try {
      const messages: ChatCompletionMessageParam[] = history.map((msg) => ({
        role: msg.sender === "user" ? "user" : "assistant",
        content: msg.body,
      }));

      // システムメッセージを追加（チャットルームIDをフォームURLに付加）
      messages.unshift(
        {
          role: "system",
          content: buildSystemPrompt(chatRoom.id),
        },
        {
          role: "system",
          content: history.length <= 1 ? INITIAL_PROMPT : "",
        }
      );

      const completion = await createChatCompletionWithFallback({
        messages,
        temperature: 0.3,
        max_tokens: 1000,
        presence_penalty: 0.3,
        frequency_penalty: 0.3,
      });

      assistantMessage = formatAssistantMessage(
        completion.choices[0].message.content ??
          "申し訳ございません。応答の生成に失敗しました。"
      );

      // ③ アシスタントの応答を保存
      await prisma.message.create({
        data: {
          chat_room_id: chatRoom.id,
          sender: "assistant",
          body: assistantMessage,
        },
      });
    } catch (error) {
      await rollbackSavedData();
      throw error;
    }

    // ④ タイトル自動生成（タイトルがない場合、かつ具体的な相談内容が含まれる場合）
    const userMessages = history.filter((m) => m.sender === "user");
    const shouldGenerateTitle = !chatRoom.title && userMessages.length >= 1;

    // 挨拶だけの場合はタイトル生成しない
    const greetingPatterns =
      /^(こんにちは|こんばんは|おはよう|はじめまして|よろしく|お願いします|お願い致します|よろしくお願いします|よろしくお願い致します)$/;
    const isGreetingOnly =
      userMessages.length === 1 && greetingPatterns.test(message.trim());

    if (shouldGenerateTitle && !isGreetingOnly) {
      try {
        // 1件目の場合は現在のメッセージ、2件目以降は1件目と2件目を組み合わせる
        let contentForTitle = message;
        if (userMessages.length >= 2) {
          // 1件目と2件目のメッセージを結合（より正確なタイトルを生成）
          const firstMessage = userMessages[0].body;
          const secondMessage = userMessages[1].body;
          contentForTitle = `${firstMessage}\n${secondMessage}`;
        }

        const titleCompletion = await createChatCompletionWithFallback({
          messages: [
            {
              role: "system",
              content:
                "以下のトラブル相談の内容を10文字以内の簡潔なタイトルにまとめてください。「〜について」「〜の件」などの形式で。",
            },
            {
              role: "user",
              content: contentForTitle,
            },
          ],
          temperature: 0.3,
          max_tokens: 30,
        });

        const generatedTitle =
          titleCompletion.choices[0].message.content?.trim() || null;

        if (generatedTitle) {
          chatRoom = await prisma.chatRoom.update({
            where: { id: chatRoom.id },
            data: { title: generatedTitle.substring(0, 100) },
          });
        }
      } catch (titleError) {
        console.error("Error generating title:", titleError);
        // タイトル生成に失敗してもチャット自体は続行
      }
    }

    const result = {
      message: assistantMessage,
      chatRoomId: chatRoom.id,
      title: chatRoom.title,
    };

    console.log("Chat completed successfully");
    console.log("=== Chat Prisma API End ===");

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Error in chat API:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "予期せぬエラーが発生しました",
      },
      { status: 500 }
    );
  }
}
