// パスワードの最低文字数（登録・再設定・変更で共通）
// 既存ユーザーのログインには影響しない（新しく設定するパスワードにのみ適用）
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MIN_LENGTH_MESSAGE = `パスワードは${PASSWORD_MIN_LENGTH}文字以上で設定してください`;
