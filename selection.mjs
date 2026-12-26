/**
 * 解析 TUI 的对话多选输入。
 *
 * 空输入返回空数组（取消），不再隐式等于 all：多个同级选项时，
 * 「直接回车」太容易把整份导出里的其他对话也一起导入。
 *
 * @param {string} input 用户输入
 * @param {number} max 最大序号
 * @returns {number[]} 升序去重的序号
 */
export function parseSelection(input, max) {
  const text = String(input ?? '').trim().toLowerCase();
  if (!text) return [];
  if (text === 'all' || text === '*') return Array.from({ length: max }, (_, i) => i + 1);
  const picked = new Set();
  for (const part of text.split(/[,，\s]+/)) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
      for (let i = from; i <= Math.min(to, max); i++) if (i >= 1) picked.add(i);
      continue;
    }
    const value = Number(part);
    if (Number.isInteger(value) && value >= 1 && value <= max) picked.add(value);
  }
  return [...picked].sort((a, b) => a - b);
}
