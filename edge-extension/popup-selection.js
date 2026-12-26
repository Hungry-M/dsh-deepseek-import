/**
 * 扩展 popup 的纯数据与纯函数（便于 Node 回归测试）。
 *
 * - checkedAfterRender：首次渲染默认全不勾；之后每次重绘（后台捕获更新会触发）
 *   都按上一次 DOM 中的真实勾选恢复，空白选择也是合法状态，不能重新变成全选。
 * - IMPORT_COMMAND：导出后重建 DSH 会话要运行的命令，popup.js 的剪贴板写入
 *   与文案都从这一处取，避免多处硬编码走偏。
 */
(function (root) {
  function checkedAfterRender(previousCheckedIds, id, initialized) {
    return initialized === true && previousCheckedIds.has(id);
  }
  const IMPORT_COMMAND = 'dsh-import-tui';
  root.DshPopupSelection = Object.freeze({ checkedAfterRender, IMPORT_COMMAND });
})(globalThis);
