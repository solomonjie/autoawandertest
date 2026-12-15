export const NICKNAME_MAX_CODE_POINTS = 12;

export function normalizeNickname(raw) {
  if (typeof raw !== 'string') return { ok: false, error: '昵称不能为空，请输入 1–12 个字符' };
  const trimmed = raw.trim();
  const length = Array.from(trimmed).length;
  if (length === 0) return { ok: false, error: '昵称不能为空，请输入 1–12 个字符' };
  if (length > NICKNAME_MAX_CODE_POINTS) return { ok: false, error: '昵称不能超过 12 个字符' };
  return { ok: true, value: trimmed };
}

const ADJECTIVES = ['闪电', '追风', '无敌', '勇敢', '快乐', '飞驰', '机灵', '稳健', '酷炫', '元气', '帅气', '淡定'];
const NOUNS = ['电瓶车', '小骑士', '鹅克星', '骑手', '小飞侠', '车神', '大侠', '玩家', '旋风', '闪电侠'];

export function generateRandomNickname(rng = Math.random) {
  const pick = (list) => {
    const index = Math.min(list.length - 1, Math.max(0, Math.floor(rng() * list.length)));
    return list[index];
  };
  let name = `${pick(ADJECTIVES)}${pick(NOUNS)}`;
  const digits = Math.floor(rng() * 100);
  const withDigits = `${name}${digits}`;
  if (Array.from(withDigits).length <= NICKNAME_MAX_CODE_POINTS) name = withDigits;
  const codePoints = Array.from(name);
  if (codePoints.length > NICKNAME_MAX_CODE_POINTS) {
    name = codePoints.slice(0, NICKNAME_MAX_CODE_POINTS).join('');
  }
  return name;
}
