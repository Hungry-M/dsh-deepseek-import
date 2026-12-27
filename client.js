const DDI_CSS = `
.ddi-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0}
.ddi-row-text{min-width:0}
.ddi-row-title{font-size:14px;line-height:20px}
.ddi-row-desc{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.ddi-row-action{display:inline-flex;align-items:center;justify-content:center;flex:none;height:36px;min-width:58px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;white-space:nowrap;cursor:pointer}
@media (hover:hover){.ddi-row-action:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-row-action:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}

.ddi-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px}
.ddi-overlay::before{content:"";position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);-webkit-backdrop-filter:var(--dsw-mask-blur)}
.ddi-dialog{position:relative;z-index:1;display:flex;flex-direction:column;box-sizing:border-box;width:min(640px,100%);max-height:min(88vh,900px);border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);outline:none;overflow:hidden}
.ddi-header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 24px 4px;flex:none}
.ddi-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.ddi-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
@media (hover:hover){.ddi-close:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ddi-body{display:flex;flex-direction:column;gap:14px;min-height:0;overflow-y:auto;padding:8px 24px 4px}
.ddi-footer{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:12px 24px 20px;flex:none}
.ddi-stack{display:flex;flex-direction:column;gap:12px;min-width:0}
.ddi-svg{display:block;flex:none}

.ddi-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;white-space:nowrap;cursor:pointer}
.ddi-btn:disabled{cursor:not-allowed;opacity:.4}
.ddi-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.ddi-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
@media (hover:hover){.ddi-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}}
.ddi-btn-outline{border:0.5px solid var(--dsw-alias-border-l3);background:transparent}
@media (hover:hover){.ddi-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-btn-ghost{background:transparent}
@media (hover:hover){.ddi-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-btn-danger{border:0.5px solid var(--dsw-alias-state-error-primary);background:transparent;color:var(--dsw-alias-state-error-primary)}
@media (hover:hover){.ddi-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-btn-sm{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}

.ddi-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;width:100%;min-height:148px;padding:18px 16px;border:1px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:center;cursor:pointer}
@media (hover:hover){.ddi-drop:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-drop:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.ddi-drop.ddi-dragging,.ddi-file.ddi-dragging{border:1px dashed var(--dsw-alias-brand-primary-new-colorprimary-new-color);background:color-mix(in srgb,var(--dsw-alias-brand-primary-new-colorprimary-new-color) 8%,transparent)}
.ddi-drop-icon{color:var(--dsw-alias-label-secondary);margin-bottom:4px}
.ddi-dragging .ddi-drop-icon{color:var(--dsw-alias-state-business-primary)}
.ddi-drop-title{font-size:14px;line-height:22px}
.ddi-drop-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-hidden-input{display:none}

.ddi-file{box-sizing:border-box;width:100%;min-height:64px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:transparent}
.ddi-file-replaceable{position:relative;border-style:dashed}
.ddi-file-row{display:flex;align-items:center;gap:12px;width:100%;min-width:0}
.ddi-file-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}
.ddi-file-text{display:flex;flex:1;flex-direction:column;min-width:0}
.ddi-file-name{font-size:14px;line-height:22px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ddi-file-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.ddi-file-action{flex:none;white-space:nowrap}
.ddi-concealed{visibility:hidden}
.ddi-replace-hint{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:10px 16px;border-radius:inherit;color:var(--dsw-alias-label-primary)}

.ddi-toolbar{display:flex;align-items:center;gap:8px;min-width:0}
.ddi-search{position:relative;display:flex;align-items:center;flex:1;min-width:0}
.ddi-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}
.ddi-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.ddi-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ddi-input-narrow{max-width:180px}
.ddi-search-input{padding-right:32px}
.ddi-search-clear{position:absolute;right:4px;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
@media (hover:hover){.ddi-search-clear:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-search-clear:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ddi-selection-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}
.ddi-selection-count{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.ddi-spacer{flex:1;min-width:0}

.ddi-list{border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);overflow:hidden}
.ddi-list-scroll{display:flex;flex-direction:column;overflow-y:auto;max-height:min(40vh,340px)}
.ddi-pick{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;min-width:0;cursor:pointer}
.ddi-pick+.ddi-pick{border-top:0.5px solid var(--dsw-alias-border-l3)}
@media (hover:hover){.ddi-pick:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-pick.ddi-picked{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,transparent)}
.ddi-check{flex:none;width:16px;height:16px;margin:3px 0 0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.ddi-pick-num{flex:none;min-width:26px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:22px;font-variant-numeric:tabular-nums}
.ddi-pick-body{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
.ddi-pick-line{display:flex;align-items:center;gap:6px;min-width:0}
.ddi-pick-title{flex:1;min-width:0;font-size:14px;line-height:22px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ddi-pick-meta{display:flex;flex-wrap:wrap;gap:2px 10px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ddi-pick-imported-meta{color:var(--dsw-alias-label-secondary)}
.ddi-pick-note{color:var(--dsw-alias-state-warn-primary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.ddi-badge{display:inline-flex;align-items:center;flex:none;padding:1px 6px;border-radius:var(--dsw-radius-sm);font-size:11px;line-height:16px;white-space:nowrap}
.ddi-badge-imported{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}
.ddi-badge-warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.ddi-badge-success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.ddi-badge-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.ddi-empty{margin:0;padding:24px 12px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}

.ddi-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.ddi-label{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.ddi-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-select-wrap{position:relative;display:flex;align-items:center}
.ddi-select{box-sizing:border-box;width:100%;height:36px;padding:0 30px 0 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;appearance:none;-webkit-appearance:none;cursor:pointer}
.ddi-select:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ddi-select-chevron{position:absolute;right:10px;display:inline-flex;color:var(--dsw-alias-label-secondary);pointer-events:none}

.ddi-advanced{border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg)}
.ddi-advanced-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:10px 12px;border:none;border-radius:var(--dsw-radius-lg);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
@media (hover:hover){.ddi-advanced-toggle:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-advanced-toggle:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
.ddi-advanced-chevron{display:inline-flex;color:var(--dsw-alias-label-secondary);transition:transform .15s ease-out}
.ddi-advanced-open{transform:rotate(180deg)}
.ddi-advanced-body{display:flex;flex-direction:column;gap:10px;padding:2px 12px 12px;min-width:0}
.ddi-check-row{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer}
.ddi-check-row input{flex:none;width:15px;height:15px;margin:3px 0 0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.ddi-check-row input:disabled{cursor:not-allowed;opacity:.6}

.ddi-estimate{display:flex;flex-direction:column;gap:2px;min-width:0}
.ddi-estimate-line{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ddi-notes{display:flex;flex-direction:column;gap:4px;margin:0;min-width:0}
.ddi-note{display:flex;align-items:flex-start;gap:6px;margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-note .ddi-svg{flex:none;margin-top:2px}
.ddi-note.ddi-warn{color:var(--dsw-alias-state-warn-primary)}
.ddi-inline-error{display:flex;align-items:flex-start;gap:6px;margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-inline-error .ddi-svg{flex:none;margin-top:2px}

.ddi-progress-block{display:flex;flex-direction:column;gap:8px;min-width:0}
.ddi-progress-text{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.ddi-bar{position:relative;overflow:hidden;width:100%;height:4px;border-radius:999px;background:var(--dsw-alias-border-l3)}
.ddi-bar-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-state-business-primary);transition:width .2s ease-out}
.ddi-bar-run{position:absolute;inset:0;transform-origin:left;background:var(--dsw-alias-state-business-primary);animation:ddi-run 2.1s cubic-bezier(.65,.815,.735,.395) infinite}
.ddi-bar-run-late{animation:ddi-run-late 2.1s cubic-bezier(.165,.84,.44,1) 1.15s infinite both}
@keyframes ddi-run{from{transform:translateX(-35%) scaleX(.35)}60%,to{transform:translateX(100%) scaleX(.9)}}
@keyframes ddi-run-late{from{transform:translateX(-200%) scaleX(2)}60%,to{transform:translateX(107%) scaleX(.08)}}
@media (prefers-reduced-motion:reduce){.ddi-bar-fill{transition:none}.ddi-bar-run{transform:translateX(30%) scaleX(.4);animation:none}.ddi-bar-run-late{display:none}}
.ddi-log{display:flex;flex-direction:column;max-height:150px;overflow-y:auto;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);padding:4px 0}
.ddi-log-item{display:flex;align-items:center;gap:8px;padding:4px 10px;min-width:0;font-size:12px;line-height:18px}
.ddi-log-title{flex:1;min-width:0;color:var(--dsw-alias-label-primary);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ddi-log-status{flex:none}

.ddi-stop-panel{display:flex;flex-direction:column;gap:8px;padding:12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-base)}
.ddi-stop-title{margin:0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-weight:500}
.ddi-stop-choice{display:flex;flex-direction:column;align-items:flex-start;gap:2px;box-sizing:border-box;width:100%;padding:8px 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
@media (hover:hover){.ddi-stop-choice:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.ddi-stop-choice:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ddi-stop-choice:disabled{cursor:not-allowed;opacity:.5}
.ddi-stop-choice-title{font-size:13px;line-height:20px}
.ddi-stop-choice-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-stop-choice-danger{border-color:var(--dsw-alias-state-error-primary)}
.ddi-stop-choice-danger .ddi-stop-choice-title{color:var(--dsw-alias-state-error-primary)}

.ddi-result{display:flex;flex-direction:column;gap:10px;min-width:0}
.ddi-result-head{display:flex;align-items:flex-start;gap:10px;min-width:0}
.ddi-result-icon{flex:none;margin-top:2px;color:var(--dsw-alias-state-success-primary)}
.ddi-result-icon-warn{color:var(--dsw-alias-state-warn-primary)}
.ddi-result-text{display:flex;flex:1;flex-direction:column;gap:8px;min-width:0}
.ddi-result-title{margin:0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.ddi-result-sub{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.ddi-section{display:flex;flex-direction:column;gap:6px;min-width:0}
.ddi-section-title{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500}
.ddi-skips{display:flex;flex-direction:column;max-height:180px;overflow-y:auto;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md)}
.ddi-skip{display:flex;flex-direction:column;gap:1px;padding:6px 10px;min-width:0}
.ddi-skip+.ddi-skip{border-top:0.5px solid var(--dsw-alias-border-l3)}
.ddi-skip-title{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.ddi-skip-reason{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-skip-detail{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.ddi-warnings{display:flex;flex-direction:column;gap:4px;min-width:0}

.ddi-error-block{display:flex;align-items:flex-start;gap:10px;min-width:0}
.ddi-error-icon{flex:none;margin-top:2px;color:var(--dsw-alias-state-error-primary)}
.ddi-error-text{display:flex;flex:1;flex-direction:column;gap:6px;min-width:0}
.ddi-error-title{margin:0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-weight:500}
.ddi-error-message{margin:0;color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.ddi-error-detail{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}

@media (max-width:560px){
  .ddi-overlay{padding:12px}
  .ddi-dialog{max-height:94vh}
  .ddi-header{padding:16px 16px 4px}
  .ddi-body{padding:8px 16px 4px}
  .ddi-footer{padding:12px 16px 16px}
  .ddi-row{flex-wrap:wrap;gap:12px}
  .ddi-list-scroll{max-height:34vh}
}
`;
window.__ModuleLoader__.load({
  id: 'dsh-deepseek-import',
  factory(require) {
    'use strict'

    // ---------------------------------------------------------------------
    // Plain browser module for DSH 0.3.0-rc.4 (no build step, no imports).
    // Settings row + own portal modal: pick a .json/.zip export, inspect it
    // on the Host, review rows, import with NDJSON progress, stop 3 ways.
    // ---------------------------------------------------------------------

    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect
    const useRef = React.useRef
    const useMemo = React.useMemo
    const useId = typeof React.useId === 'function' ? React.useId : function () { return 'ddi' }

    const NS = 'dshDeepseekImport'
    const SLOT = 'settings.general.group.data.item'
    const ROW_ID = 'dsh-deepseek-import'
    const ROUTE_INSPECT = 'api/dsh-deepseek-import/inspect'
    const ROUTE_IMPORT = 'api/dsh-deepseek-import/import'
    const ROUTE_STOP = 'api/dsh-deepseek-import/stop'
    const STYLESHEET_PATH = 'dsh-deepseek-import.css'
    const EMPTY_LIST = Object.freeze([])
    const EMPTY_MAP = Object.freeze({})

    // ---------------------------------------------------------------------
    // Styles (installed by the renderer from meta().stylesheets; a <style>
    // fallback is installed from apply() only if the renderer did not).
    // Only --dsw-alias-* / --dsw-* theme tokens, transparent, currentColor.
    // ---------------------------------------------------------------------
    const CSS = DDI_CSS;

    // ---------------------------------------------------------------------
    // Locale dictionaries (zh + en). Any other active language falls back
    // through our own English text when the locale service returns the key.
    // ---------------------------------------------------------------------
    const zh = {
      'settings.title': '导入 DeepSeek 对话',
      'settings.description': '从本插件导出的 JSON 或 DeepSeek 官网导出的 ZIP 文件导入对话，在工作区中继续。',
      'settings.action': '导入 DeepSeek 对话',

      'dialog.title': '导入 DeepSeek 对话',
      'dialog.close': '关闭',
      'dialog.cancel': '取消',
      'dialog.drop': '将文件拖到此处，或点击选择',
      'dialog.dropActive': '松开以选择此文件',
      'dialog.dropHint': '支持本插件导出的 .json，或 DeepSeek 官网导出的 deepseek_data-*.zip',
      'dialog.replaceHint': '松开以替换当前文件',
      'dialog.fileInput': '选择 DeepSeek 对话导出文件',
      'dialog.idleNote': '文件仅在本机 DSH 内解析，不会发送到 DeepSeek 或其它外部服务器。',
      'dialog.fileUnsupported': '不支持的文件类型：请选择 .json 或 .zip 文件。',
      'dialog.changeFile': '更换文件',
      'dialog.workspace': '导入到工作区',
      'dialog.noWorkspaces': '没有可用的工作区。请先在工作区页面创建一个工作区。',
      'dialog.uploading': '正在上传 {percent}%',
      'dialog.inspecting': '正在上传并解析文件…',

      'review.kind.json': 'JSON 导出',
      'review.kind.zip': '官方 ZIP 导出',
      'review.kind.unknown': '导出文件',
      'review.rowsCount': '共 {count} 个对话',
      'review.searchLabel': '搜索标题或会话 ID',
      'review.searchPlaceholder': '搜索标题或会话 ID…',
      'review.clearSearch': '清除搜索',
      'review.selectAll': '全选当前结果',
      'review.selectAllHint': '选择当前搜索结果中尚未导入的对话；已导入的对话需要单独勾选。',
      'review.clear': '清空选择',
      'review.selectedCount': '已选 {count} / {total}',
      'review.shownCount': '当前显示 {count} 个',
      'review.noRows': '这个导出文件里没有可导入的对话。',
      'review.noMatches': '没有匹配的对话。',
      'review.imported': '已导入',
      'review.importedDate': '导入于 {date}',
      'review.contentChanged': '源会话有更新',
      'review.duplicateWarn': '已勾选已导入的对话：本次会作为新会话再次导入（已自动允许重复导入）。',
      'review.importedDefaultNote': '已导入的对话默认不勾选；手动勾选后会作为新会话再次导入。',
      'review.oneTimeNote': '导入是一次性的，不会同步 DeepSeek 官网后续对话。',
      'review.repeatNote': '重复导入会创建新的会话，不会覆盖原有会话。',
      'review.estimateLine': '已选 {count} 个对话 · {messages} 条消息 · 约 {tokens} tokens',
      'review.estimateLineChars': '已选 {count} 个对话 · {messages} 条消息 · 约 {characters} 字',
      'review.estimateCost': ' · 约 {cost}',
      'review.estimateNote': '费用为按模型价格估算的参考值；导入本身不调用模型，不产生模型调用费用。',
      'review.advanced': '高级选项',
      'review.advancedHide': '收起高级选项',
      'review.tail': '只导入每个对话的最后 N 轮',
      'review.tailPlaceholder': '留空 = 全部轮次',
      'review.tailInvalid': '轮数必须是大于 0 的整数。',
      'review.fromMatch': '从包含以下文本的用户消息开始',
      'review.fromMatchPlaceholder': '留空 = 从第一条消息开始',
      'review.keepInterrupted': '保留中断的助手输出（不替换为占位提示）',
      'review.textOnly': '仅导入文本（不保存图片与附件）',
      'review.allowDuplicate': '允许重复导入（忽略已导入标记）',
      'review.allowDuplicateForced': '已勾选已导入的对话，已自动允许重复导入。',
      'review.branch': '导入分支',
      'review.branchCurrent': '当前分支（默认，{count} 条消息）',
      'review.branchCurrentPlain': '当前分支（默认）',
      'review.branchOption': '分支 #{index} · {count} 条消息',
      'review.branchTagCurrent': '当前',
      'review.branchTagLatest': '最新',
      'review.branchTagLongest': '最长',
      'review.branchNote': '仅在只选一个 ZIP 对话时可用；默认导入官方当前分支。',
      'review.branchesCount': '{count} 个分支',
      'review.import.one': '导入 {count} 个对话',
      'review.import.other': '导入 {count} 个对话',
      'review.importEmpty': '请先选择要导入的对话。',
      'review.noWorkspace': '请先选择目标工作区。',
      'review.turns': '{count} 轮',
      'review.messages': '{count} 条消息',
      'review.chars': '{count} 字',
      'review.untitled': '（无标题）',
      'review.tokensShort': '≈ {tokens} tokens',
      'review.workspacePath': '路径：{path}',
      'review.pickLabel': '选择第 {index} 个对话：{title}',

      'progress.preparing': '正在准备导入…',
      'progress.uploading': '正在上传 {percent}%',
      'progress.inspecting': '正在上传并解析文件…',
      'progress.reinspecting': '正在重新解析文件并重试导入…',
      'progress.target': '导入到工作区：{workspace}',
      'progress.count': '正在导入 {done}/{total}',
      'progress.current': '当前：{title}',
      'progress.currentPhase': '当前：{title}（{phase}）',
      'progress.phase.writing': '写入会话',
      'progress.phase.attaching': '加入工作区',
      'progress.phase.other': '处理中',
      'progress.stop': '停止…',
      'progress.close': '关闭',
      'progress.closeHint': '关闭窗口会中止本次导入请求：已完成的会话保留，未完成的会话不会导入。',
      'progress.items': '已处理的对话',
      'progress.item.imported': '已导入',
      'progress.item.skipped': '已跳过',

      'stop.title': '要停止导入吗？',
      'stop.continue': '继续导入',
      'stop.continueHint': '关闭此面板并继续当前导入。',
      'stop.keep': '保留已完成并停止',
      'stop.keepHint': '等待当前对话写入完成，然后停止；已完成的会话保留在工作区。',
      'stop.discard': '停止并丢弃',
      'stop.discardHint': '停止并丢弃：本次已导入的会话会从工作区移除并归档；会话文件仍保留在本机，可稍后用 dsh-import CLI 清理。',
      'stop.pendingKeep': '正在停止：等待当前对话完成并保留已完成部分…',
      'stop.pendingDiscard': '正在停止并丢弃本次已导入的会话…',
      'stop.stoppingKeep': '正在停止（保留已完成）…',
      'stop.stoppingDiscard': '正在停止并丢弃…',
      'stop.notRunning': '导入已结束，正在读取结果…',
      'stop.requestFailed': '停止请求失败：{message}',

      'done.title.imported': '导入完成',
      'done.title.stopped': '导入已停止',
      'done.title.discarded': '已停止并丢弃',
      'done.imported.one': '已导入 {count} 个会话到「{name}」。',
      'done.imported.other': '已导入 {count} 个会话到「{name}」。',
      'done.stoppedKeep.one': '已停止；已完成的 {count} 个会话已保留在「{name}」。',
      'done.stoppedKeep.other': '已停止；已完成的 {count} 个会话已保留在「{name}」。',
      'done.stoppedKeepNone': '已停止；没有已完成的会话被导入。',
      'done.discarded.one': '已停止并丢弃：{count} 个会话已从工作区移除并归档。',
      'done.discarded.other': '已停止并丢弃：{count} 个会话已从工作区移除并归档。',
      'done.discardedNone': '已停止并丢弃：本次没有需要移除的会话。',
      'done.discardFilesNote': '会话文件仍保留在本机；需要彻底清理时，可在退出 DSH 后使用 dsh-import 的 CLI（或 dsh-session delete）。',
      'done.skipped.one': '跳过 {count} 个会话',
      'done.skipped.other': '跳过 {count} 个会话',
      'done.orphanNote': '会话 {id} 已写入，但未能加入工作区；可稍后手动附加或重新导入。',
      'done.orphansNote': '有 {count} 个会话已写入但未加入工作区。',
      'done.rollbackFailed': '以下会话未能从工作区移除或归档：{ids}',
      'done.estimate': '估算：{label}',
      'done.estimateNote': '导入不调用模型，不产生模型调用费用。',
      'done.attachments': '附件：已保存 {saved}，未保存/仅文本 {omitted}，失败 {failed}',
      'done.attachmentsFailed': '以下附件保存失败：{names}',
      'done.ledgerError': '导入记录未更新：{error}',
      'done.warnings': '提示',
      'done.done': '完成',
      'done.again': '再导入一个',

      'error.title': '导入未完成',
      'error.forbidden': '没有权限：此操作仅限本机所有者（owner）。',
      'error.too-large': '文件过大，超出上传上限。',
      'error.too-largeLimit': '文件过大，超出上传上限（{limit}）。',
      'error.unsupported-file': '不支持的文件类型：请选择 .json 或 .zip 文件。',
      'error.missing-manifest': '这不是 DeepSeek 官方导出：缺少 manifest.json。',
      'error.missing-index': '这不是 DeepSeek 官方导出：缺少 chat_session_index.json，或无法读取。',
      'error.unsupported-version': '不支持该导出格式版本。',
      'error.unreadable-archive': '文件不是可读取的 ZIP 压缩包。',
      'error.no-conversations': '没有可导入的对话。',
      'error.staging-failed': '无法暂存上传文件，请检查磁盘空间后重试。',
      'error.busy': '已有另一个导入正在进行，请稍后再试。',
      'error.token-not-found': '暂存的上传文件已失效，请重新选择文件。',
      'error.token-expired': '暂存的上传文件已过期，请重新选择文件。',
      'error.workspace-not-found': '目标工作区不存在，请重新选择工作区。',
      'error.host-unavailable': '当前 DSH 环境不支持宿主写入（host write chain 不可用）。',
      'error.write-failed': '写入会话失败。',
      'error.stopped-discarded': '已停止并丢弃。',
      'error.cancelled': '导入已取消。',
      'error.invalid-argument': '参数无效。',
      'error.no-match': '内容不匹配。',
      'error.read-failed': '读取源文件失败。',
      'error.internal-error': '服务器内部错误。',
      'error.transport': '网络或传输错误：{message}',
      'error.invalid-json': '服务器返回了无效的响应数据。',
      'error.stream-ended': '服务器在返回结果前结束了响应。',
      'error.http': '请求失败（HTTP {status}）。',
      'error.unknown': '导入失败：{message}',
      'error.retry': '重试',
      'error.retryImport': '重试导入',
      'error.backToReview': '返回检查',
      'error.reselect': '重新选择文件',
      'error.close': '关闭',

      'skip.reason.already-imported': '已导入，已跳过',
      'skip.reason.duplicate-in-run': '同一批选择中有重复会话，已跳过',
      'skip.reason.write-failed': '写入会话失败',
      'skip.reason.attach-failed': '会话已写入但未能加入工作区',
      'skip.reason.workspace-not-found': '目标工作区不存在',
      'skip.reason.invalid-argument': '参数无效',
      'skip.reason.no-match': '内容不匹配',
      'skip.reason.unsupported-file': '不支持的文件',
      'skip.reason.no-conversations': '没有可导入的会话',
      'skip.detail.identical': '内容相同',
      'skip.detail.existing-newer': '已有导入的源会话更新',
      'skip.detail.existing-more-complete': '已有导入的会话更完整',
      'skip.detail.existing-source-priority': '已有导入的来源优先级更高',
      'skip.detail.existing-tie': '已有导入内容相同或更优',
    }

    const en = {
      'settings.title': 'Import DeepSeek chats',
      'settings.description': 'Import chats from this plugin’s JSON export or a DeepSeek website ZIP export and continue them in a workspace.',
      'settings.action': 'Import DeepSeek chats',

      'dialog.title': 'Import DeepSeek chats',
      'dialog.close': 'Close',
      'dialog.cancel': 'Cancel',
      'dialog.drop': 'Drop a file here, or click to choose',
      'dialog.dropActive': 'Release to choose this file',
      'dialog.dropHint': 'Supports this plugin’s .json export or a deepseek_data-*.zip exported from the DeepSeek website',
      'dialog.replaceHint': 'Release to replace the current file',
      'dialog.fileInput': 'Choose a DeepSeek chat export file',
      'dialog.idleNote': 'The file is parsed inside this local DSH instance and is not sent to DeepSeek or any other external server.',
      'dialog.fileUnsupported': 'Unsupported file type: choose a .json or .zip file.',
      'dialog.changeFile': 'Change file',
      'dialog.workspace': 'Import into workspace',
      'dialog.noWorkspaces': 'No workspaces are available. Create a workspace first.',
      'dialog.uploading': 'Uploading {percent}%',
      'dialog.inspecting': 'Uploading and inspecting the file…',

      'review.kind.json': 'JSON export',
      'review.kind.zip': 'Official ZIP export',
      'review.kind.unknown': 'Export file',
      'review.rowsCount': '{count} conversations',
      'review.searchLabel': 'Search title or conversation ID',
      'review.searchPlaceholder': 'Search title or conversation ID…',
      'review.clearSearch': 'Clear search',
      'review.selectAll': 'Select all shown',
      'review.selectAllHint': 'Selects not-yet-imported chats in the current search results; imported chats must be selected individually.',
      'review.clear': 'Clear selection',
      'review.selectedCount': '{count} of {total} selected',
      'review.shownCount': '{count} shown',
      'review.noRows': 'This export file contains no importable conversations.',
      'review.noMatches': 'No conversations match.',
      'review.imported': 'Imported',
      'review.importedDate': 'imported {date}',
      'review.contentChanged': 'Source changed',
      'review.duplicateWarn': 'Already-imported chats are selected: they will be imported again as new sessions (duplicate import is enabled automatically).',
      'review.importedDefaultNote': 'Already-imported chats are unselected by default; selecting one imports it again as a new session.',
      'review.oneTimeNote': 'The import runs once; later chats on the DeepSeek website are not synced automatically.',
      'review.repeatNote': 'Importing again creates new sessions and never overwrites existing ones.',
      'review.estimateLine': 'Selected {count} chats · {messages} messages · ≈ {tokens} tokens',
      'review.estimateLineChars': 'Selected {count} chats · {messages} messages · ≈ {characters} chars',
      'review.estimateCost': ' · ≈ {cost}',
      'review.estimateNote': 'Cost is a reference estimate based on model pricing; importing itself does not call a model and incurs no model usage cost.',
      'review.advanced': 'Advanced options',
      'review.advancedHide': 'Hide advanced options',
      'review.tail': 'Import only the last N turns of each chat',
      'review.tailPlaceholder': 'Empty = all turns',
      'review.tailInvalid': 'Turns must be a whole number greater than 0.',
      'review.fromMatch': 'Start at the first user message containing',
      'review.fromMatchPlaceholder': 'Empty = start from the first message',
      'review.keepInterrupted': 'Keep interrupted assistant output (instead of a placeholder)',
      'review.textOnly': 'Text only (do not save images or attachments)',
      'review.allowDuplicate': 'Allow duplicate imports (ignore imported marks)',
      'review.allowDuplicateForced': 'Already-imported chats are selected, so duplicate import is enabled automatically.',
      'review.branch': 'Branch to import',
      'review.branchCurrent': 'Current branch (default, {count} messages)',
      'review.branchCurrentPlain': 'Current branch (default)',
      'review.branchOption': 'Branch #{index} · {count} messages',
      'review.branchTagCurrent': 'current',
      'review.branchTagLatest': 'latest',
      'review.branchTagLongest': 'longest',
      'review.branchNote': 'Available when exactly one ZIP chat is selected; the official current branch is imported by default.',
      'review.branchesCount': '{count} branches',
      'review.import.one': 'Import {count} chat',
      'review.import.other': 'Import {count} chats',
      'review.importEmpty': 'Select at least one chat to import.',
      'review.noWorkspace': 'Choose a destination workspace first.',
      'review.turns': '{count} turns',
      'review.messages': '{count} messages',
      'review.chars': '{count} chars',
      'review.untitled': '(untitled)',
      'review.tokensShort': '≈ {tokens} tokens',
      'review.workspacePath': 'Path: {path}',
      'review.pickLabel': 'Select chat {index}: {title}',

      'progress.preparing': 'Preparing import…',
      'progress.uploading': 'Uploading {percent}%',
      'progress.inspecting': 'Uploading and inspecting the file…',
      'progress.reinspecting': 'Re-inspecting the file and retrying the import…',
      'progress.target': 'Importing into {workspace}',
      'progress.count': 'Importing {done}/{total}',
      'progress.current': 'Current: {title}',
      'progress.currentPhase': 'Current: {title} ({phase})',
      'progress.phase.writing': 'writing session',
      'progress.phase.attaching': 'attaching to workspace',
      'progress.phase.other': 'working',
      'progress.stop': 'Stop…',
      'progress.close': 'Close',
      'progress.closeHint': 'Closing this dialog cancels the import request: completed sessions stay; unfinished ones are not imported.',
      'progress.items': 'Processed chats',
      'progress.item.imported': 'Imported',
      'progress.item.skipped': 'Skipped',

      'stop.title': 'Stop importing?',
      'stop.continue': 'Continue importing',
      'stop.continueHint': 'Close this panel and keep importing.',
      'stop.keep': 'Keep completed and stop',
      'stop.keepHint': 'Waits for the chat being written to finish, then stops; completed sessions stay in the workspace.',
      'stop.discard': 'Stop and discard',
      'stop.discardHint': 'Stop and discard: sessions imported by this run are removed from the workspace and archived; session files remain on disk and can be cleaned up later with the dsh-import CLI.',
      'stop.pendingKeep': 'Stopping: waiting for the current chat to finish; completed chats will be kept…',
      'stop.pendingDiscard': 'Stopping and discarding the sessions imported by this run…',
      'stop.stoppingKeep': 'Stopping (keeping completed)…',
      'stop.stoppingDiscard': 'Stopping and discarding…',
      'stop.notRunning': 'The import already finished; reading the result…',
      'stop.requestFailed': 'Stop request failed: {message}',

      'done.title.imported': 'Import complete',
      'done.title.stopped': 'Import stopped',
      'done.title.discarded': 'Stopped and discarded',
      'done.imported.one': 'Imported {count} session into “{name}”.',
      'done.imported.other': 'Imported {count} sessions into “{name}”.',
      'done.stoppedKeep.one': 'Stopped; the {count} completed session was kept in “{name}”.',
      'done.stoppedKeep.other': 'Stopped; the {count} completed sessions were kept in “{name}”.',
      'done.stoppedKeepNone': 'Stopped; no completed sessions were imported.',
      'done.discarded.one': 'Stopped and discarded: {count} session was removed from the workspace and archived.',
      'done.discarded.other': 'Stopped and discarded: {count} sessions were removed from the workspace and archived.',
      'done.discardedNone': 'Stopped and discarded: there were no sessions to remove from this run.',
      'done.discardFilesNote': 'Session files remain on disk; to clean them up completely, quit DSH and use the dsh-import CLI (or dsh-session delete).',
      'done.skipped.one': '{count} conversation skipped',
      'done.skipped.other': '{count} conversations skipped',
      'done.orphanNote': 'Session {id} was written but could not be added to the workspace; attach it manually or import again.',
      'done.orphansNote': '{count} sessions were written but not added to the workspace.',
      'done.rollbackFailed': 'These sessions could not be removed or archived: {ids}',
      'done.estimate': 'Estimate: {label}',
      'done.estimateNote': 'Importing does not call a model and incurs no model usage cost.',
      'done.attachments': 'Attachments: {saved} saved, {omitted} omitted/text-only, {failed} failed',
      'done.attachmentsFailed': 'Attachments that failed to save: {names}',
      'done.ledgerError': 'Import record was not updated: {error}',
      'done.warnings': 'Notes',
      'done.done': 'Done',
      'done.again': 'Import another',

      'error.title': 'Import not completed',
      'error.forbidden': 'Forbidden: this action is only available to the local owner.',
      'error.too-large': 'The file is too large: it exceeds the upload limit.',
      'error.too-largeLimit': 'The file is too large: the limit is {limit}.',
      'error.unsupported-file': 'Unsupported file type: choose a .json or .zip file.',
      'error.missing-manifest': 'This is not a DeepSeek export: manifest.json is missing.',
      'error.missing-index': 'This is not a DeepSeek export: chat_session_index.json is missing or unreadable.',
      'error.unsupported-version': 'This export format version is not supported.',
      'error.unreadable-archive': 'The file is not a readable ZIP archive.',
      'error.no-conversations': 'The export contains no importable conversations.',
      'error.staging-failed': 'Could not stage the upload. Check free disk space and try again.',
      'error.busy': 'Another import is already running. Try again later.',
      'error.token-not-found': 'The staged upload is no longer available; choose the file again.',
      'error.token-expired': 'The staged upload has expired; choose the file again.',
      'error.workspace-not-found': 'The chosen workspace no longer exists; choose another workspace.',
      'error.host-unavailable': 'The host write chain is unavailable in this DSH environment.',
      'error.write-failed': 'Failed to write the session.',
      'error.stopped-discarded': 'Stopped and discarded.',
      'error.cancelled': 'The import was cancelled.',
      'error.invalid-argument': 'Invalid argument.',
      'error.no-match': 'No matching content.',
      'error.read-failed': 'Failed to read the source file.',
      'error.internal-error': 'Internal server error.',
      'error.transport': 'Network or transport error: {message}',
      'error.invalid-json': 'The server returned an invalid response.',
      'error.stream-ended': 'The server ended the response before returning a result.',
      'error.http': 'The request failed (HTTP {status}).',
      'error.unknown': 'Import failed: {message}',
      'error.retry': 'Retry',
      'error.retryImport': 'Retry import',
      'error.backToReview': 'Back to review',
      'error.reselect': 'Choose another file',
      'error.close': 'Close',

      'skip.reason.already-imported': 'Already imported; skipped',
      'skip.reason.duplicate-in-run': 'Duplicate conversation in this selection; skipped',
      'skip.reason.write-failed': 'Failed to write the session',
      'skip.reason.attach-failed': 'Session was written but could not be attached',
      'skip.reason.workspace-not-found': 'Workspace not found',
      'skip.reason.invalid-argument': 'Invalid argument',
      'skip.reason.no-match': 'No matching content',
      'skip.reason.unsupported-file': 'Unsupported file',
      'skip.reason.no-conversations': 'No importable conversations',
      'skip.detail.identical': 'identical content',
      'skip.detail.existing-newer': 'existing import is newer',
      'skip.detail.existing-more-complete': 'existing import is more complete',
      'skip.detail.existing-source-priority': 'existing import has a higher-priority source',
      'skip.detail.existing-tie': 'existing import ties or wins',
    }

    const ERROR_KEYS = {
      forbidden: 'error.forbidden',
      'too-large': 'error.too-large',
      'unsupported-file': 'error.unsupported-file',
      'missing-manifest': 'error.missing-manifest',
      'missing-index': 'error.missing-index',
      'unsupported-version': 'error.unsupported-version',
      'unreadable-archive': 'error.unreadable-archive',
      'no-conversations': 'error.no-conversations',
      'staging-failed': 'error.staging-failed',
      busy: 'error.busy',
      'token-not-found': 'error.token-not-found',
      'token-expired': 'error.token-expired',
      'workspace-not-found': 'error.workspace-not-found',
      'host-unavailable': 'error.host-unavailable',
      'write-failed': 'error.write-failed',
      'stopped-discarded': 'error.stopped-discarded',
      cancelled: 'error.cancelled',
      'invalid-argument': 'error.invalid-argument',
      'no-match': 'error.no-match',
      'read-failed': 'error.read-failed',
      'internal-error': 'error.internal-error',
      transport: 'error.transport',
      'invalid-json': 'error.invalid-json',
      'stream-ended': 'error.stream-ended',
      http: 'error.http',
      unknown: 'error.unknown',
    }

    // ---------------------------------------------------------------------
    // Translation + formatting helpers
    // ---------------------------------------------------------------------
    function hasOwn(object, key) {
      return Object.prototype.hasOwnProperty.call(object, key)
    }

    function hasDictKey(key) {
      return hasOwn(en, key) || hasOwn(zh, key)
    }

    function interpolate(text, vars) {
      if (!vars || typeof text !== 'string') return text
      return text.replace(/\{(\w+)\}/g, function (match, name) {
        return hasOwn(vars, name) ? String(vars[name]) : match
      })
    }

    function tf(t, key, vars) {
      var text
      if (typeof t === 'function') {
        try { text = t(key, vars) } catch (error) { text = undefined }
      }
      if (typeof text !== 'string' || text === '' || text === key) {
        text = hasOwn(en, key) ? en[key] : hasOwn(zh, key) ? zh[key] : key
      }
      return interpolate(text, vars)
    }

    function tfPlural(t, base, count, vars) {
      var merged = Object.assign({ count: String(count) }, vars || {})
      return tf(t, base + (count === 1 ? '.one' : '.other'), merged)
    }

    function errMessage(error) {
      if (error === null || error === undefined) return 'unknown error'
      if (typeof error === 'string') return error
      if (typeof error.message === 'string' && error.message) return error.message
      if (typeof error.name === 'string' && error.name) return error.name
      try { return String(error) } catch (e) { return 'unknown error' }
    }

    function baseName(path) {
      var text = path === null || path === undefined ? '' : String(path)
      if (!text) return ''
      var parts = text.split(/[\\/]+/).filter(Boolean)
      return parts.length ? parts[parts.length - 1] : ''
    }

    function workspaceLabel(workspace) {
      if (!workspace || typeof workspace !== 'object') return ''
      if (workspace.title && String(workspace.title).trim()) return String(workspace.title).trim()
      var base = baseName(workspace.path)
      if (base) return base
      return workspace.workspaceId ? String(workspace.workspaceId) : ''
    }

    function importedWorkspaceLabel(mark, workspaces) {
      if (!mark || typeof mark !== 'object') return ''
      if (mark.workspaceName && String(mark.workspaceName).trim()) return String(mark.workspaceName).trim()
      if (Array.isArray(workspaces)) {
        for (var i = 0; i < workspaces.length; i++) {
          var w = workspaces[i]
          if (!w) continue
          if ((mark.workspaceId && w.workspaceId === mark.workspaceId) || (mark.workspacePath && w.path === mark.workspacePath)) {
            var label = workspaceLabel(w)
            if (label) return label
          }
        }
      }
      var fromPath = baseName(mark.workspacePath)
      if (fromPath) return fromPath
      return mark.workspaceId ? String(mark.workspaceId) : ''
    }

    function fileSizeText(bytes) {
      var n = Number(bytes)
      if (!isFinite(n) || n < 0) return ''
      if (n < 1024) return Math.round(n) + ' B'
      var units = ['KB', 'MB', 'GB', 'TB']
      var value = n / 1024
      var index = 0
      while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
      var rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10
      return rounded + ' ' + units[index]
    }

    function formatTokens(value) {
      var n = Number(value)
      if (!isFinite(n)) return '0'
      try { return Math.round(n).toLocaleString() } catch (error) { return String(Math.round(n)) }
    }

    function formatCost(cost, currency) {
      var n = Number(cost)
      if (!isFinite(n)) return ''
      var num = n.toFixed(4).replace(/\.?0+$/, '')
      if (num === '' || num === '-0') num = '0'
      var cur = currency ? String(currency).toUpperCase() : 'CNY'
      if (cur === 'CNY') return '¥' + num
      if (cur === 'USD') return '$' + num
      return cur + ' ' + num
    }

    function toDateValue(value) {
      if (value === null || value === undefined || value === '') return null
      if (typeof value === 'number') {
        if (!isFinite(value)) return null
        var fromNumber = new Date(value)
        return isNaN(fromNumber.getTime()) ? null : fromNumber
      }
      if (typeof value === 'string') {
        var text = value.trim()
        if (!text) return null
        var parsed = /^\d+$/.test(text) ? new Date(Number(text)) : new Date(text)
        return isNaN(parsed.getTime()) ? null : parsed
      }
      return null
    }

    function numericTime(value) {
      var date = toDateValue(value)
      return date ? date.getTime() : null
    }

    function defaultFormatDate(value) {
      var date = toDateValue(value)
      if (!date) return ''
      try { return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(date) } catch (error) { return date.toLocaleDateString() }
    }

    function defaultFormatTime(value) {
      var date = toDateValue(value)
      if (!date) return ''
      try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date) } catch (error) { return date.toLocaleString() }
    }

    function summarizeEstimate(rows) {
      var out = { messages: 0, turns: 0, characters: 0, tokens: 0, hasTokens: false, hasCost: false, cost: 0, currency: 'CNY' }
      var allHaveCost = rows.length > 0
      var currency = null
      var costSum = 0
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i] || {}
        if (typeof row.messages === 'number' && isFinite(row.messages)) out.messages += row.messages
        if (typeof row.turns === 'number' && isFinite(row.turns)) out.turns += row.turns
        if (typeof row.characters === 'number' && isFinite(row.characters)) out.characters += row.characters
        var est = row.estimate && typeof row.estimate === 'object' ? row.estimate : null
        var tokens = null
        if (est && typeof est.tokens === 'number' && isFinite(est.tokens)) tokens = est.tokens
        else if (typeof row.estimatedTokens === 'number' && isFinite(row.estimatedTokens)) tokens = row.estimatedTokens
        if (tokens !== null) { out.tokens += tokens; out.hasTokens = true }
        if (est && typeof est.cost === 'number' && isFinite(est.cost)) {
          var cur = est.currency ? String(est.currency) : 'CNY'
          if (currency === null) currency = cur
          if (cur === currency) costSum += est.cost
          else allHaveCost = false
        } else {
          allHaveCost = false
        }
      }
      if (allHaveCost && currency !== null) { out.hasCost = true; out.cost = costSum; out.currency = currency }
      return out
    }

    function errorText(error, t) {
      var err = error && typeof error === 'object' ? error : { reason: 'unknown', message: String(error || '') }
      var reason = typeof err.reason === 'string' && err.reason ? err.reason : 'unknown'
      if (reason === 'too-large' && typeof err.limit === 'number' && isFinite(err.limit)) {
        return tf(t, 'error.too-largeLimit', { limit: fileSizeText(err.limit) })
      }
      var key = ERROR_KEYS[reason]
      if (!key && reason === 'unknown') key = 'error.unknown'
      if (key && hasDictKey(key)) {
        if (reason === 'transport') return tf(t, key, { message: err.message ? String(err.message) : '' })
        if (reason === 'http') return tf(t, key, { status: err.status !== undefined && err.status !== null ? String(err.status) : '' })
        if (reason === 'unknown') return tf(t, key, { message: err.message ? String(err.message) : reason })
        return tf(t, key)
      }
      return tf(t, 'error.unknown', { message: err.message ? String(err.message) : reason })
    }

    function errorDetail(error) {
      if (!error || typeof error !== 'object') return ''
      var reason = typeof error.reason === 'string' ? error.reason : 'unknown'
      var message = typeof error.message === 'string' ? error.message.trim() : ''
      if (!message) return ''
      if (reason === 'invalid-argument' || reason === 'no-match' || reason === 'read-failed' || reason === 'internal-error' || reason === 'write-failed' || reason === 'staging-failed' || reason === 'unknown') return message
      if (reason === 'too-large' && typeof error.limit !== 'number') return message
      return ''
    }

    function isRetryableInspectReason(reason) {
      return reason === 'transport' || reason === 'invalid-json' || reason === 'staging-failed' || reason === 'busy' || reason === 'internal-error' || reason === 'read-failed' || reason === 'http' || reason === 'unknown'
    }

    function skipReasonText(skip, t) {
      var item = skip && typeof skip === 'object' ? skip : { reason: String(skip || '') }
      var reason = typeof item.reason === 'string' ? item.reason : ''
      var detail = typeof item.detail === 'string' ? item.detail : ''
      var text
      if (reason && hasDictKey('skip.reason.' + reason)) text = tf(t, 'skip.reason.' + reason)
      else if (reason) text = reason
      else text = tf(t, 'error.unknown', { message: '' })
      if (detail && hasDictKey('skip.detail.' + detail)) text += ' · ' + tf(t, 'skip.detail.' + detail)
      else if (detail && detail !== reason) text += ' · ' + detail
      return text
    }

    function contentChanged(row, mark) {
      if (!row || !mark) return false
      var rowFp = row.contentFingerprint || (row.fingerprint && typeof row.fingerprint === 'object' ? row.fingerprint.content : '')
      var markFp = mark.contentFingerprint
      if (rowFp && markFp) return String(rowFp) !== String(markFp)
      var rowTime = numericTime(row.updatedAt !== undefined && row.updatedAt !== null ? row.updatedAt : row.createdAt)
      var markTime = numericTime(mark.sourceUpdatedAt)
      if (rowTime !== null && markTime !== null) return rowTime > markTime
      return false
    }

    // Map a progress/item/current entry back to the inspected row it belongs to.
    // Item indexes are positions in selected order; conversationId wins when present.
    function runRowFor(entry, run, rows) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(rows)) return null
      if (entry.conversationId !== undefined && entry.conversationId !== null && entry.conversationId !== '') {
        for (var i = 0; i < rows.length; i++) {
          if (rows[i] && rows[i].conversationId !== undefined && rows[i].conversationId !== null && String(rows[i].conversationId) === String(entry.conversationId)) return rows[i]
        }
      }
      if (run && Array.isArray(run.picks) && typeof entry.index === 'number' && entry.index >= 0 && entry.index < run.picks.length) {
        var pickIndex = run.picks[entry.index]
        for (var j = 0; j < rows.length; j++) {
          if (rows[j] && rows[j].index === pickIndex) return rows[j]
        }
      }
      return null
    }

    function isSupportedFile(file) {
      if (!file) return false
      var name = String(file.name || '').toLowerCase()
      if (name.slice(-5) === '.json' || name.slice(-4) === '.zip') return true
      var type = String(file.type || '').toLowerCase()
      return type === 'application/json' || type === 'application/zip' || type === 'application/x-zip-compressed' || type === 'application/x-zip'
    }

    function isZipFile(file) {
      return !!file && String(file.name || '').toLowerCase().slice(-4) === '.zip'
    }

    function isFileDrag(event) {
      if (!event || !event.dataTransfer || !event.dataTransfer.types) return false
      try { return Array.prototype.indexOf.call(event.dataTransfer.types, 'Files') !== -1 } catch (error) { return false }
    }

    function focusableWithin(root) {
      if (!root || typeof root.querySelectorAll !== 'function') return []
      var selector = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      var nodes
      try { nodes = root.querySelectorAll(selector) } catch (error) { return [] }
      var out = []
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i]
        if (!node || (node.hasAttribute && node.hasAttribute('disabled'))) continue
        try {
          var view = node.ownerDocument && node.ownerDocument.defaultView ? node.ownerDocument.defaultView : (typeof window !== 'undefined' ? window : null)
          if (view && typeof view.getComputedStyle === 'function') {
            var style = view.getComputedStyle(node)
            if (style && (style.display === 'none' || style.visibility === 'hidden')) continue
          }
        } catch (error) { /* keep the node */ }
        out.push(node)
      }
      return out
    }

    function defaultOptions() {
      return { tail: '', fromMatch: '', keepInterrupted: false, textOnly: false, allowDuplicate: false }
    }

    function initialRunState() {
      return { started: null, progress: { done: 0, total: 0, current: null }, items: [], stoppedMode: null, stopPanelOpen: false, stopPending: null, stopError: null, stopInfo: null }
    }

    function optionsToUi(built) {
      var o = built && typeof built === 'object' ? built : {}
      return {
        tail: o.tail === undefined || o.tail === null ? '' : String(o.tail),
        fromMatch: typeof o.fromMatch === 'string' ? o.fromMatch : '',
        keepInterrupted: !!o.keepInterrupted,
        textOnly: !!o.textOnly,
        allowDuplicate: !!o.allowDuplicate,
      }
    }

    function normalizeError(error) {
      if (!error || typeof error !== 'object') return { reason: 'unknown', message: error === null || error === undefined ? '' : String(error) }
      var out = {
        reason: typeof error.reason === 'string' && error.reason ? error.reason : 'unknown',
        message: typeof error.message === 'string' ? error.message : '',
      }
      if (typeof error.limit === 'number' && isFinite(error.limit)) out.limit = error.limit
      if (Array.isArray(error.removed)) out.removed = error.removed
      if (Array.isArray(error.rollbackFailed)) out.rollbackFailed = error.rollbackFailed
      if (typeof error.detail === 'string') out.detail = error.detail
      if (typeof error.status === 'number') out.status = error.status
      return out
    }

    function normalizeSuccess(value) {
      var v = value && typeof value === 'object' ? value : {}
      var created = Array.isArray(v.created) ? v.created : []
      var skipped = Array.isArray(v.skipped) ? v.skipped : []
      var sessionIds = Array.isArray(v.sessionIds) ? v.sessionIds : []
      var count = created.length
      if (!count) count = typeof v.conversationCount === 'number' ? v.conversationCount : sessionIds.length
      var workspaceName = v.workspaceName ? String(v.workspaceName) : (baseName(v.workspacePath) || (v.workspaceId ? String(v.workspaceId) : ''))
      return {
        kind: v.stopped === 'keep' ? 'stopped-keep' : 'imported',
        workspaceId: v.workspaceId ? String(v.workspaceId) : '',
        workspacePath: v.workspacePath ? String(v.workspacePath) : '',
        workspaceName: workspaceName,
        count: count,
        created: created,
        skipped: skipped,
        stopped: v.stopped === 'keep' ? 'keep' : null,
        discarded: Array.isArray(v.discarded) ? v.discarded : [],
        rollbackFailed: Array.isArray(v.rollbackFailed) ? v.rollbackFailed : [],
        orphans: Array.isArray(v.orphans) ? v.orphans : [],
        alreadyImported: Array.isArray(v.alreadyImported) ? v.alreadyImported : [],
        estimate: v.estimate && typeof v.estimate === 'object' ? v.estimate : null,
        attachments: v.attachments && typeof v.attachments === 'object' ? v.attachments : null,
        ledger: v.ledger && typeof v.ledger === 'object' ? v.ledger : null,
        warnings: Array.isArray(v.warnings) ? v.warnings.filter(function (w) { return typeof w === 'string' && w.trim() }) : [],
      }
    }

    function normalizeDiscarded(error) {
      var e = error && typeof error === 'object' ? error : {}
      var removed = Array.isArray(e.removed) ? e.removed : (Array.isArray(e.discarded) ? e.discarded : [])
      var rollbackFailed = Array.isArray(e.rollbackFailed) ? e.rollbackFailed : []
      return {
        kind: 'discarded',
        removed: removed,
        count: removed.length,
        rollbackFailed: rollbackFailed,
        message: typeof e.message === 'string' ? e.message : '',
        skipped: Array.isArray(e.skipped) ? e.skipped : [],
        warnings: Array.isArray(e.warnings) ? e.warnings.filter(function (w) { return typeof w === 'string' && w.trim() }) : [],
        estimate: e.estimate && typeof e.estimate === 'object' ? e.estimate : null,
        attachments: e.attachments && typeof e.attachments === 'object' ? e.attachments : null,
        ledger: e.ledger && typeof e.ledger === 'object' ? e.ledger : null,
      }
    }

    function idOf(value) {
      if (value === null || value === undefined) return ''
      if (typeof value === 'string' || typeof value === 'number') return String(value)
      if (typeof value === 'object') {
        if (typeof value.sessionId === 'string' || typeof value.sessionId === 'number') return String(value.sessionId)
        if (typeof value.id === 'string' || typeof value.id === 'number') return String(value.id)
      }
      return ''
    }

    // ---------------------------------------------------------------------
    // Network helpers: exact fetch routes; carrier fetch when present, XHR
    // fallback (upload progress + incremental responseText polling) when not.
    // All helpers resolve (never reject) with one of:
    //   { ok: true, value } | { ok: false, error } | { cancelled: true }
    // streamImport resolves { ok: true, outcome } | { ok: false, error } | { cancelled: true }.
    // ---------------------------------------------------------------------
    function resolveUrl(route) {
      try {
        var base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : undefined
        if (base) return new URL(route, base).href
      } catch (error) { /* fall through */ }
      return route
    }

    function getCarrier() {
      try {
        var transport = globalThis.__DSH_TRANSPORT__
        if (transport && typeof transport.fetch === 'function') {
          return function (input, init) { return transport.fetch(input, init) }
        }
      } catch (error) { /* no carrier */ }
      return null
    }

    function parseJsonText(text) {
      if (typeof text !== 'string' || !text.trim()) return null
      try { return JSON.parse(text) } catch (error) { return undefined }
    }

    function errorFromResponse(status, text, fallbackReason) {
      if (status === 403) return { reason: 'forbidden', message: text && text.length < 300 ? text.trim() : '' }
      var parsed = parseJsonText(text)
      if (parsed && typeof parsed === 'object' && parsed.ok === false && parsed.error && typeof parsed.error === 'object') {
        return normalizeError(parsed.error)
      }
      if (status === 413) return { reason: 'too-large', message: '', status: status }
      if (status === 415) return { reason: 'unsupported-file', message: '', status: status }
      return { reason: fallbackReason || 'http', status: status, message: text ? String(text).slice(0, 300) : ('HTTP ' + status) }
    }

    function inspectFile(file, options) {
      var opts = options || {}
      var signal = opts.signal || null
      var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {}
      var url = resolveUrl(ROUTE_INSPECT + '?name=' + encodeURIComponent(file && file.name ? file.name : 'export'))
      var carrier = getCarrier()

      if (carrier) {
        return new Promise(function (resolve) {
          var settled = false
          function done(result) { if (settled) return; settled = true; resolve(result) }
          if (signal && signal.aborted) { done({ cancelled: true }); return }
          if (signal) signal.addEventListener('abort', function () { done({ cancelled: true }) }, { once: true })
          Promise.resolve().then(function () {
            return carrier(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file, signal: signal || undefined })
          }).then(function (response) {
            if (settled) return
            var status = typeof response.status === 'number' ? response.status : 200
            return response.text().then(function (text) {
              if (settled) return
              if (status === 403) { done({ ok: false, error: errorFromResponse(403, text) }); return }
              var parsed = parseJsonText(text)
              if (parsed && typeof parsed === 'object') {
                if (parsed.ok === true) { done({ ok: true, value: parsed.value && typeof parsed.value === 'object' ? parsed.value : {} }); return }
                if (parsed.ok === false && parsed.error) { done({ ok: false, error: normalizeError(parsed.error) }); return }
              }
              if (status !== 200) { done({ ok: false, error: errorFromResponse(status, text) }); return }
              done({ ok: false, error: { reason: 'invalid-json', message: '' } })
            })
          }).catch(function (error) {
            if (settled) return
            if (signal && signal.aborted) { done({ cancelled: true }); return }
            done({ ok: false, error: { reason: 'transport', message: errMessage(error) } })
          })
        })
      }

      return new Promise(function (resolve) {
        var settled = false
        function done(result) { if (settled) return; settled = true; resolve(result) }
        if (signal && signal.aborted) { done({ cancelled: true }); return }
        var xhr
        try { xhr = new XMLHttpRequest() } catch (error) { done({ ok: false, error: { reason: 'transport', message: errMessage(error) } }); return }
        xhr.open('POST', url, true)
        xhr.setRequestHeader('content-type', 'application/octet-stream')
        xhr.upload.onprogress = function (event) {
          if (event && event.lengthComputable && event.total > 0) onProgress(Math.max(0, Math.min(1, event.loaded / event.total)))
        }
        xhr.upload.onload = function () { onProgress(1) }
        xhr.onload = function () {
          if (settled) return
          var status = xhr.status
          var text = xhr.responseText || ''
          if (status === 403) { done({ ok: false, error: errorFromResponse(403, text) }); return }
          var parsed = parseJsonText(text)
          if (parsed && typeof parsed === 'object') {
            if (parsed.ok === true) { done({ ok: true, value: parsed.value && typeof parsed.value === 'object' ? parsed.value : {} }); return }
            if (parsed.ok === false && parsed.error) { done({ ok: false, error: normalizeError(parsed.error) }); return }
          }
          if (status !== 200) { done({ ok: false, error: errorFromResponse(status, text) }); return }
          done({ ok: false, error: { reason: 'invalid-json', message: '' } })
        }
        xhr.onerror = function () { done({ ok: false, error: { reason: 'transport', message: 'network error' } }) }
        xhr.onabort = function () { done({ cancelled: true }) }
        if (signal) signal.addEventListener('abort', function () { try { xhr.abort() } catch (error) {} done({ cancelled: true }) }, { once: true })
        try { xhr.send(file) } catch (error) { done({ ok: false, error: { reason: 'transport', message: errMessage(error) } }) }
      })
    }

    function postJson(route, body, options) {
      var opts = options || {}
      var signal = opts.signal || null
      var url = resolveUrl(route)
      var init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      if (signal) init.signal = signal
      var carrier = getCarrier()
      return new Promise(function (resolve) {
        var settled = false
        function done(result) { if (settled) return; settled = true; resolve(result) }
        if (signal && signal.aborted) { done({ cancelled: true }); return }
        if (signal) signal.addEventListener('abort', function () { done({ cancelled: true }) }, { once: true })
        var send
        if (carrier) send = function () { return carrier(url, init) }
        else send = function () { return fetch(url, init) }
        Promise.resolve().then(send).then(function (response) {
          if (settled) return
          var status = typeof response.status === 'number' ? response.status : 200
          return response.text().then(function (text) {
            if (settled) return
            if (status === 403) { done({ ok: false, error: errorFromResponse(403, text) }); return }
            var parsed = parseJsonText(text)
            if (parsed && typeof parsed === 'object') {
              if (parsed.ok === true) { done({ ok: true, value: parsed.value }); return }
              if (parsed.ok === false && parsed.error) { done({ ok: false, error: normalizeError(parsed.error) }); return }
            }
            if (status !== 200) { done({ ok: false, error: errorFromResponse(status, text) }); return }
            done({ ok: false, error: { reason: 'invalid-json', message: '' } })
          })
        }).catch(function (error) {
          if (settled) return
          if (signal && signal.aborted) { done({ cancelled: true }); return }
          done({ ok: false, error: { reason: 'transport', message: errMessage(error) } })
        })
      })
    }

    function postStop(mode, options) {
      return postJson(ROUTE_STOP, { mode: mode }, options)
    }

    function createNdjsonReader(onLine) {
      var buffer = ''
      var outcome
      var hasOutcome = false
      var invalid = false
      var ended = false

      function consume(line) {
        var trimmed = line.replace(/\r$/, '')
        if (trimmed.trim() === '') return false
        var parsed
        try { parsed = JSON.parse(trimmed) } catch (error) { invalid = true; return true }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.type !== 'string') { invalid = true; return true }
        if (parsed.type === 'outcome') {
          if (parsed.outcome && typeof parsed.outcome === 'object' && !Array.isArray(parsed.outcome)) {
            outcome = parsed.outcome
            hasOutcome = true
            return true
          }
          invalid = true
          return true
        }
        try { onLine(parsed) } catch (error) { /* listener errors must not corrupt the stream state */ }
        return false
      }

      return {
        push: function (text) {
          if (invalid || hasOutcome || ended) return true
          buffer += text
          var index
          while ((index = buffer.indexOf('\n')) !== -1) {
            var line = buffer.slice(0, index)
            buffer = buffer.slice(index + 1)
            if (consume(line)) return true
          }
          return false
        },
        finish: function () {
          ended = true
          if (!invalid && !hasOutcome && buffer.trim() !== '') consume(buffer)
          buffer = ''
          if (invalid) return { ok: false, error: { reason: 'invalid-json', message: 'the server answered with invalid JSON' } }
          if (!hasOutcome) return { ok: false, error: { reason: 'stream-ended', message: 'the server ended the response without a result' } }
          return { ok: true, outcome: outcome }
        },
      }
    }

    function streamWithFetch(carrier, url, payload, signal, onLine) {
      return new Promise(function (resolve) {
        var settled = false
        function done(result) { if (settled) return; settled = true; resolve(result) }
        if (signal && signal.aborted) { done({ cancelled: true }); return }
        var reader = createNdjsonReader(onLine)

        function finishReader() {
          var fin = reader.finish()
          if (fin.ok) done({ ok: true, outcome: fin.outcome })
          else done({ ok: false, error: fin.error })
        }

        if (signal) signal.addEventListener('abort', function () { done({ cancelled: true }) }, { once: true })

        Promise.resolve().then(function () {
          return carrier(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: payload,
            signal: signal || undefined,
          })
        }).then(function (response) {
          if (settled) return
          var status = typeof response.status === 'number' ? response.status : 200
          if (status === 403) {
            return response.text().then(function (text) { done({ ok: false, error: errorFromResponse(403, text) }) })
          }
          if (status !== 200) {
            return response.text().then(function (text) {
              var parsed = parseJsonText(text)
              if (parsed && parsed.ok === false && parsed.error) { done({ ok: false, error: normalizeError(parsed.error) }); return }
              done({ ok: false, error: errorFromResponse(status, text) })
            })
          }
          var body = response.body
          var streamReader = null
          if (body && typeof body.getReader === 'function') {
            try { streamReader = body.getReader() } catch (error) { streamReader = null }
          }
          if (!streamReader) {
            return response.text().then(function (text) {
              if (settled) return
              reader.push(String(text || ''))
              finishReader()
            })
          }
          var decoder = new TextDecoder('utf-8')
          function pump() {
            return streamReader.read().then(function (chunk) {
              if (settled) { try { streamReader.cancel() } catch (error) {} return }
              if (chunk.done) {
                var tail = ''
                try { tail = decoder.decode() } catch (error) {}
                if (tail) reader.push(tail)
                finishReader()
                return
              }
              var value = chunk.value
              var text = typeof value === 'string' ? value : decoder.decode(value, { stream: true })
              if (text && reader.push(text)) {
                try { streamReader.cancel() } catch (error) {}
                finishReader()
                return
              }
              return pump()
            })
          }
          return pump()
        }).catch(function (error) {
          if (settled) return
          if (signal && signal.aborted) { done({ cancelled: true }); return }
          done({ ok: false, error: { reason: 'transport', message: errMessage(error) } })
        })
      })
    }

    function streamWithXhr(url, payload, signal, onLine) {
      return new Promise(function (resolve) {
        var settled = false
        function done(result) { if (settled) return; settled = true; resolve(result) }
        if (signal && signal.aborted) { done({ cancelled: true }); return }
        var reader = createNdjsonReader(onLine)
        var offset = 0
        var xhr
        try { xhr = new XMLHttpRequest() } catch (error) { done({ ok: false, error: { reason: 'transport', message: errMessage(error) } }); return }

        function finishReader() {
          var fin = reader.finish()
          if (fin.ok) done({ ok: true, outcome: fin.outcome })
          else done({ ok: false, error: fin.error })
        }

        function consume() {
          if (settled) return true
          var full = ''
          try { full = xhr.responseText || '' } catch (error) { full = '' }
          if (full.length > offset) {
            var text = full.slice(offset)
            offset = full.length
            if (reader.push(text)) {
              try { xhr.abort() } catch (error) {}
              finishReader()
              return true
            }
          }
          return false
        }

        xhr.open('POST', url, true)
        xhr.setRequestHeader('content-type', 'application/json')
        xhr.setRequestHeader('accept', 'application/x-ndjson')
        xhr.onprogress = function () {
          if (xhr.status === 200) consume()
        }
        xhr.onload = function () {
          if (settled) return
          var status = xhr.status
          var text = xhr.responseText || ''
          if (status === 403) { done({ ok: false, error: errorFromResponse(403, text) }); return }
          if (status !== 200) {
            var parsed = parseJsonText(text)
            if (parsed && parsed.ok === false && parsed.error) { done({ ok: false, error: normalizeError(parsed.error) }); return }
            done({ ok: false, error: errorFromResponse(status, text) }); return
          }
          if (!consume()) finishReader()
        }
        xhr.onerror = function () { done({ ok: false, error: { reason: 'transport', message: 'network error' } }) }
        xhr.onabort = function () { done({ cancelled: true }) }
        if (signal) signal.addEventListener('abort', function () { try { xhr.abort() } catch (error) {} done({ cancelled: true }) }, { once: true })
        try { xhr.send(payload) } catch (error) { done({ ok: false, error: { reason: 'transport', message: errMessage(error) } }) }
      })
    }

    function streamImport(body, options) {
      var opts = options || {}
      var signal = opts.signal || null
      var onLine = typeof opts.onLine === 'function' ? opts.onLine : function () {}
      var url = resolveUrl(ROUTE_IMPORT)
      var payload = JSON.stringify(body)
      var carrier = getCarrier()
      if (carrier) return streamWithFetch(carrier, url, payload, signal, onLine)
      return streamWithXhr(url, payload, signal, onLine)
    }

    // ---------------------------------------------------------------------
    // Icons (inline SVG, currentColor; no external assets)
    // ---------------------------------------------------------------------
    function svgIcon(name, size) {
      var s = typeof size === 'number' ? size : 16
      var attrs = {
        width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', className: 'ddi-svg',
      }
      if (name === 'upload') return h('svg', attrs, h('path', { d: 'M12 16V4' }), h('path', { d: 'M7 9l5-5 5 5' }), h('path', { d: 'M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2' }))
      if (name === 'close') return h('svg', attrs, h('path', { d: 'M6 6l12 12' }), h('path', { d: 'M18 6L6 18' }))
      if (name === 'file') return h('svg', attrs, h('path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z' }), h('path', { d: 'M14 3v5h5' }))
      if (name === 'check') return h('svg', attrs, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M8 12.5l2.7 2.7L16 9.5' }))
      if (name === 'warn') return h('svg', attrs, h('path', { d: 'M12 4l9 15H3z' }), h('path', { d: 'M12 10v4' }), h('path', { d: 'M12 17h.01' }))
      if (name === 'error') return h('svg', attrs, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 8v4.5' }), h('path', { d: 'M12 16h.01' }))
      if (name === 'info') return h('svg', attrs, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 11v5' }), h('path', { d: 'M12 8h.01' }))
      if (name === 'chevron') return h('svg', attrs, h('path', { d: 'M6 9l6 6 6-6' }))
      return h('svg', attrs)
    }

    function cx() {
      var out = []
      for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i])
      return out.join(' ')
    }

    function progressBar(options) {
      var o = options || {}
      var label = typeof o.label === 'string' ? o.label : ''
      if (typeof o.total === 'number' && o.total > 0) {
        var done = Math.max(0, Math.min(o.total, typeof o.done === 'number' ? o.done : 0))
        var percent = Math.round((done / o.total) * 100)
        return h('div', { className: 'ddi-bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': o.total, 'aria-valuenow': done },
          h('span', { className: 'ddi-bar-fill', style: { width: percent + '%' } })
        )
      }
      return h('div', { className: 'ddi-bar', role: 'progressbar', 'aria-label': label },
        h('span', { className: 'ddi-bar-run' }),
        h('span', { className: 'ddi-bar-run ddi-bar-run-late' })
      )
    }

    // ---------------------------------------------------------------------
    // Settings row + dialog
    // ---------------------------------------------------------------------
    function ImportSessionsRow(props) {
      var t = props.t
      var openState = useState(false)
      var open = openState[0]
      var setOpen = openState[1]
      var openerRef = useRef(null)

      function openDialog() { setOpen(true) }
      function closeDialog() { setOpen(false) }

      return h(React.Fragment, null,
        h('div', { className: 'ddi-row' },
          h('div', { className: 'ddi-row-text' },
            h('div', { className: 'ddi-row-title' }, tf(t, 'settings.title')),
            h('div', { className: 'ddi-row-desc' }, tf(t, 'settings.description'))
          ),
          h('button', { type: 'button', ref: openerRef, className: 'ddi-row-action', 'data-ddi': 'open-dialog', onClick: openDialog }, tf(t, 'settings.action'))
        ),
        open ? h(ImportDialog, Object.assign({}, props, { onClose: closeDialog, openerRef: openerRef })) : null
      )
    }

    function ImportDialog(props) {
      var t = props.t
      var useWorkspacesHook = typeof props.useWorkspaces === 'function' ? props.useWorkspaces : function (selector) { return selector({ items: EMPTY_LIST }) }
      var useSessionsHook = typeof props.useSessions === 'function' ? props.useSessions : function (selector) { return selector({ byId: EMPTY_MAP }) }
      var refreshSessions = typeof props.refreshSessions === 'function' ? props.refreshSessions : null
      var refreshSoon = typeof props.refreshSoon === 'function' ? props.refreshSoon : null
      var fmtDate = typeof props.formatDate === 'function' ? props.formatDate : defaultFormatDate
      var fmtTime = typeof props.formatTime === 'function' ? props.formatTime : defaultFormatTime
      var reactId = useId()
      var idsBase = typeof reactId === 'string' && reactId ? 'ddi-' + reactId.replace(/[^A-Za-z0-9_-]/g, '') : 'ddi-dialog'
      var titleId = idsBase + '-title'
      var hintId = idsBase + '-drop-hint'

      var workspaces = useWorkspacesHook(function (state) { return state && Array.isArray(state.items) ? state.items : EMPTY_LIST })
      var currentSessionId = useSessionsHook(function (state) {
        if (!state || !state.byId) return undefined
        var list = Object.values(state.byId)
        for (var i = 0; i < list.length; i++) {
          var session = list[i]
          if (session && session.retainedBy && (session.retainedBy.mainView || 0) > 0) return session.id
        }
        return undefined
      })
      var defaultWorkspaceId = useMemo(function () {
        if (!workspaces || !workspaces.length) return undefined
        if (currentSessionId) {
          for (var i = 0; i < workspaces.length; i++) {
            var w = workspaces[i]
            if (w && Array.isArray(w.sessionIds) && w.sessionIds.indexOf(currentSessionId) !== -1) return w.workspaceId
          }
        }
        return workspaces[0] ? workspaces[0].workspaceId : undefined
      }, [workspaces, currentSessionId])

      var phaseState = useState('idle')
      var phase = phaseState[0]
      var setPhase = phaseState[1]
      var fileState = useState(null)
      var file = fileState[0]
      var setFile = fileState[1]
      var inspectState = useState(null)
      var inspectValue = inspectState[0]
      var setInspectValue = inspectState[1]
      var inspectProgressState = useState(null)
      var inspectProgress = inspectProgressState[0]
      var setInspectProgress = inspectProgressState[1]
      var fileErrorState = useState(null)
      var fileError = fileErrorState[0]
      var setFileError = fileErrorState[1]
      var queryState = useState('')
      var query = queryState[0]
      var setQuery = queryState[1]
      var selectedState = useState([])
      var selected = selectedState[0]
      var setSelected = selectedState[1]
      var workspaceChoiceState = useState(undefined)
      var workspaceChoice = workspaceChoiceState[0]
      var setWorkspaceChoice = workspaceChoiceState[1]
      var branchChoiceState = useState('')
      var branchChoice = branchChoiceState[0]
      var setBranchChoice = branchChoiceState[1]
      var optionsState = useState(defaultOptions)
      var options = optionsState[0]
      var setOptions = optionsState[1]
      var advancedState = useState(false)
      var advancedOpen = advancedState[0]
      var setAdvancedOpen = advancedState[1]
      var runStatePair = useState(initialRunState)
      var runState = runStatePair[0]
      var setRunState = runStatePair[1]
      var resultState = useState(null)
      var result = resultState[0]
      var setResult = resultState[1]
      var errorStatePair = useState(null)
      var errorState = errorStatePair[0]
      var setErrorState = errorStatePair[1]
      var draggingState = useState(false)
      var dragging = draggingState[0]
      var setDragging = draggingState[1]

      var mountedRef = useRef(true)
      var requestRef = useRef(null)
      var runActiveRef = useRef(false)
      var runRef = useRef(null)
      var tokenStaleRef = useRef(false)
      var pendingRetryRef = useRef(false)
      var dialogRef = useRef(null)
      var fileInputRef = useRef(null)

      // ---- derived state -------------------------------------------------
      var rows = inspectValue && Array.isArray(inspectValue.rows) ? inspectValue.rows : EMPTY_LIST
      var rowMap = useMemo(function () {
        var map = {}
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i]
          if (row && typeof row.index === 'number') map[row.index] = row
        }
        return map
      }, [rows])
      var selectedSorted = useMemo(function () {
        var list = []
        for (var i = 0; i < selected.length; i++) {
          var index = selected[i]
          if (rowMap[index] !== undefined && list.indexOf(index) === -1) list.push(index)
        }
        list.sort(function (a, b) { return a - b })
        return list
      }, [selected, rowMap])
      var selectedRows = useMemo(function () {
        var list = []
        for (var i = 0; i < selectedSorted.length; i++) list.push(rowMap[selectedSorted[i]])
        return list
      }, [selectedSorted, rowMap])
      var selectedSet = useMemo(function () {
        var set = {}
        for (var i = 0; i < selectedSorted.length; i++) set[selectedSorted[i]] = true
        return set
      }, [selectedSorted])
      var trimmedQuery = query.trim().toLowerCase()
      var filteredRows = useMemo(function () {
        if (!trimmedQuery) return rows
        return rows.filter(function (row) {
          if (!row) return false
          var haystack = (String(row.title || '') + '\n' + String(row.conversationId || '') + '\n' + '#' + String((typeof row.index === 'number' ? row.index : 0) + 1)).toLowerCase()
          return haystack.indexOf(trimmedQuery) !== -1
        })
      }, [rows, trimmedQuery])
      var effectiveWorkspaceId = workspaceChoice !== undefined && workspaces.some(function (w) { return w && w.workspaceId === workspaceChoice }) ? workspaceChoice : defaultWorkspaceId
      var workspace = null
      for (var wi = 0; wi < workspaces.length; wi++) {
        if (workspaces[wi] && workspaces[wi].workspaceId === effectiveWorkspaceId) { workspace = workspaces[wi]; break }
      }
      var hasImportedSelected = selectedRows.some(function (row) { return !!(row && row.imported) })
      var allowDuplicateEffective = hasImportedSelected || !!options.allowDuplicate
      var branchRow = inspectValue && inspectValue.kind === 'zip' && selectedRows.length === 1 && selectedRows[0] && Array.isArray(selectedRows[0].branches) && selectedRows[0].branches.length > 1 ? selectedRows[0] : null
      var branchValue = ''
      if (branchRow && branchChoice) {
        for (var bi = 0; bi < branchRow.branches.length; bi++) {
          if (branchRow.branches[bi] && String(branchRow.branches[bi].leafId) === String(branchChoice)) { branchValue = String(branchChoice); break }
        }
      }
      var fromMatchVisible = selectedRows.length === 1 && !!inspectValue && inspectValue.kind !== 'zip'
      var tailRaw = String(options.tail === null || options.tail === undefined ? '' : options.tail).trim()
      var tailInvalid = tailRaw !== '' && !/^[1-9]\d*$/.test(tailRaw)
      var canImport = phase === 'review' && selectedRows.length > 0 && !!workspace && !tailInvalid
      var estimateSummary = useMemo(function () { return summarizeEstimate(selectedRows) }, [selectedRows])
      var doneWorkspaceName = result && result.workspaceName ? result.workspaceName : (runRef.current && runRef.current.workspaceLabel ? runRef.current.workspaceLabel : '')

      // ---- effects -------------------------------------------------------
      useEffect(function () {
        mountedRef.current = true
        return function () {
          mountedRef.current = false
          var controller = requestRef.current
          requestRef.current = null
          if (controller && !controller.signal.aborted) { try { controller.abort() } catch (error) {} }
          if (runActiveRef.current) {
            runActiveRef.current = false
            if (refreshSessions) { try { refreshSessions() } catch (error) {} }
            if (refreshSoon) { try { refreshSoon(700) } catch (error) {} }
          }
        }
      }, [])

      useEffect(function () {
        var previous = typeof document !== 'undefined' ? document.activeElement : null
        return function () {
          var opener = props.openerRef && props.openerRef.current
          var target = opener && opener.isConnected !== false ? opener : previous
          if (target && typeof target.focus === 'function') { try { target.focus() } catch (error) {} }
        }
      }, [])

      useEffect(function () {
        function onKeyDown(event) {
          if (event.key === 'Escape') {
            if (event.defaultPrevented) return
            event.preventDefault()
            event.stopPropagation()
            if (runState.stopPanelOpen) {
              if (!runState.stopPending) patchRun({ stopPanelOpen: false, stopError: null })
              return
            }
            closeDialog()
            return
          }
          if (event.key !== 'Tab') return
          var root = dialogRef.current
          if (!root) return
          var list = focusableWithin(root)
          var active = typeof document !== 'undefined' ? document.activeElement : null
          if (!list.length) {
            event.preventDefault()
            if (typeof root.focus === 'function') root.focus()
            return
          }
          var first = list[0]
          var last = list[list.length - 1]
          var inside = typeof root.contains === 'function' && active ? root.contains(active) : false
          if (event.shiftKey) {
            if (!inside || active === first || active === root) { event.preventDefault(); last.focus() }
          } else if (!inside || active === last) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return function () { document.removeEventListener('keydown', onKeyDown, true) }
      })

      var focusKey = phase + '|' + (runState.stopPanelOpen ? '1' : '0') + '|' + (result && result.kind ? result.kind : '')
      useEffect(function () {
        var root = dialogRef.current
        if (!root) return
        var target = typeof root.querySelector === 'function' ? root.querySelector('[data-modal-autofocus]') : null
        if (target && typeof target.focus === 'function') {
          try { target.focus({ preventScroll: true }) } catch (error) { try { target.focus() } catch (error2) {} }
        } else if (typeof root.focus === 'function') {
          try { root.focus({ preventScroll: true }) } catch (error) { try { root.focus() } catch (error2) {} }
        }
      }, [focusKey])

      // ---- state helpers -------------------------------------------------
      function patchRun(patch) {
        setRunState(function (previous) {
          return Object.assign({}, previous, typeof patch === 'function' ? patch(previous) : patch)
        })
      }

      function abortRequest() {
        var controller = requestRef.current
        requestRef.current = null
        if (controller && !controller.signal.aborted) { try { controller.abort() } catch (error) {} }
      }

      function closeDialog() {
        var controller = requestRef.current
        if (controller && !controller.signal.aborted) { try { controller.abort() } catch (error) {} }
        try { props.onClose() } catch (error) {}
      }

      function resetToIdle() {
        abortRequest()
        tokenStaleRef.current = false
        pendingRetryRef.current = false
        runRef.current = null
        runActiveRef.current = false
        setFile(null)
        setInspectValue(null)
        setInspectProgress(null)
        setFileError(null)
        setQuery('')
        setSelected([])
        setBranchChoice('')
        setOptions(defaultOptions())
        setAdvancedOpen(false)
        setResult(null)
        setErrorState(null)
        setDragging(false)
        setRunState(initialRunState())
        setPhase('idle')
      }

      function applyInspect(value, fileArg) {
        var rawRows = Array.isArray(value.rows) ? value.rows : []
        var normalizedRows = []
        for (var i = 0; i < rawRows.length; i++) {
          var row = rawRows[i]
          if (row && typeof row === 'object') {
            normalizedRows.push(typeof row.index === 'number' ? row : Object.assign({ index: i }, row))
          }
        }
        var kind = value.kind === 'zip' || value.kind === 'json' ? value.kind : (isZipFile(fileArg) ? 'zip' : 'json')
        var nextValue = Object.assign({}, value, {
          token: typeof value.token === 'string' ? value.token : '',
          fileName: value.fileName || (fileArg && fileArg.name) || '',
          kind: kind,
          rows: normalizedRows,
        })
        setInspectValue(nextValue)
        var defaultPicked = []
        for (var j = 0; j < normalizedRows.length; j++) {
          if (!normalizedRows[j].imported) defaultPicked.push(normalizedRows[j].index)
        }
        setSelected(defaultPicked)
        setQuery('')
        setBranchChoice('')
        setOptions(defaultOptions())
        setAdvancedOpen(false)
        setFileError(null)
        tokenStaleRef.current = false
        pendingRetryRef.current = false
      }

      function startInspectFresh(nextFile) {
        if (!nextFile) { resetToIdle(); return }
        abortRequest()
        tokenStaleRef.current = false
        pendingRetryRef.current = false
        runRef.current = null
        runActiveRef.current = false
        setFile(nextFile)
        setInspectValue(null)
        setInspectProgress(null)
        setFileError(null)
        setQuery('')
        setSelected([])
        setBranchChoice('')
        setOptions(defaultOptions())
        setAdvancedOpen(false)
        setResult(null)
        setErrorState(null)
        setDragging(false)
        setRunState(initialRunState())
        setPhase('inspecting')
        var controller = new AbortController()
        requestRef.current = controller
        inspectFile(nextFile, {
          signal: controller.signal,
          onProgress: function (fraction) {
            if (requestRef.current === controller && mountedRef.current) setInspectProgress(fraction)
          },
        }).then(function (response) {
          if (requestRef.current !== controller || controller.signal.aborted || !mountedRef.current) return
          requestRef.current = null
          if (response && response.cancelled) return
          if (!response || response.ok !== true) {
            var error = response && response.error ? response.error : { reason: 'transport', message: 'the inspect request failed' }
            setErrorState({ error: normalizeError(error), retry: 'inspect' })
            setPhase('error')
            return
          }
          var value = response.value || {}
          if (typeof value.token !== 'string' || !value.token) {
            setErrorState({ error: { reason: 'invalid-json', message: '' }, retry: 'inspect' })
            setPhase('error')
            return
          }
          applyInspect(value, nextFile)
          setPhase('review')
        }, function (error) {
          if (requestRef.current !== controller || controller.signal.aborted || !mountedRef.current) return
          requestRef.current = null
          setErrorState({ error: { reason: 'transport', message: errMessage(error) }, retry: 'inspect' })
          setPhase('error')
        })
      }

      function reinspectAndRun(params) {
        var currentFile = file
        if (!currentFile) { resetToIdle(); return }
        abortRequest()
        runRef.current = params
        pendingRetryRef.current = true
        tokenStaleRef.current = true
        setInspectProgress(null)
        setFileError(null)
        setErrorState(null)
        setResult(null)
        setDragging(false)
        setRunState(initialRunState())
        setPhase('inspecting')
        var controller = new AbortController()
        requestRef.current = controller
        inspectFile(currentFile, {
          signal: controller.signal,
          onProgress: function (fraction) {
            if (requestRef.current === controller && mountedRef.current) setInspectProgress(fraction)
          },
        }).then(function (response) {
          if (requestRef.current !== controller || controller.signal.aborted || !mountedRef.current) return
          requestRef.current = null
          if (response && response.cancelled) return
          if (!response || response.ok !== true) {
            var error = response && response.error ? response.error : { reason: 'transport', message: 'the inspect request failed' }
            setErrorState({ error: normalizeError(error), retry: 'import' })
            setPhase('error')
            return
          }
          var value = response.value || {}
          if (typeof value.token !== 'string' || !value.token) {
            setErrorState({ error: { reason: 'invalid-json', message: '' }, retry: 'import' })
            setPhase('error')
            return
          }
          applyInspect(value, currentFile)
          var wanted = Array.isArray(params.picks) ? params.picks : []
          var newRows = Array.isArray(value.rows) ? value.rows : []
          var valid = []
          for (var i = 0; i < wanted.length; i++) {
            var wantedIndex = wanted[i]
            if (valid.indexOf(wantedIndex) !== -1) continue
            for (var r = 0; r < newRows.length; r++) {
              if (newRows[r] && newRows[r].index === wantedIndex) { valid.push(wantedIndex); break }
            }
          }
          if (!valid.length) {
            if (params.workspaceId) setWorkspaceChoice(params.workspaceId)
            setPhase('review')
            return
          }
          setSelected(valid)
          if (params.workspaceId) setWorkspaceChoice(params.workspaceId)
          setBranchChoice(params.branchChoice || '')
          setOptions(optionsToUi(params.options))
          startRun(Object.assign({}, params, { token: value.token, picks: valid }))
        }, function (error) {
          if (requestRef.current !== controller || controller.signal.aborted || !mountedRef.current) return
          requestRef.current = null
          setErrorState({ error: { reason: 'transport', message: errMessage(error) }, retry: 'import' })
          setPhase('error')
        })
      }

      function cancelInspect() {
        var wasRetry = pendingRetryRef.current
        pendingRetryRef.current = false
        abortRequest()
        setInspectProgress(null)
        setFileError(null)
        if (wasRetry && inspectValue) {
          tokenStaleRef.current = true
          setPhase('review')
        } else {
          setFile(null)
          setPhase('idle')
        }
      }

      function chooseFile(chosen) {
        if (!chosen) return
        if (!isSupportedFile(chosen)) {
          setFileError(tf(t, 'dialog.fileUnsupported'))
          return
        }
        setFileError(null)
        startInspectFresh(chosen)
      }

      function handleFileInputChange(event) {
        var input = event && event.target ? event.target : null
        var chosen = input && input.files && input.files.length ? input.files[0] : null
        if (input) { try { input.value = '' } catch (error) {} }
        if (chosen) chooseFile(chosen)
      }

      function pickFile() {
        var input = fileInputRef.current
        if (input && typeof input.click === 'function') { try { input.click() } catch (error) {} }
      }

      function claimFileDrag(event) {
        if (!isFileDrag(event)) return false
        try { event.stopPropagation() } catch (error) {}
        return true
      }

      var dragHandlers = {
        onDragEnter: function (event) {
          if (!claimFileDrag(event)) return
          event.preventDefault()
          try { event.dataTransfer.dropEffect = 'copy' } catch (error) {}
          setDragging(true)
        },
        onDragOver: function (event) {
          if (!claimFileDrag(event)) return
          event.preventDefault()
          try { event.dataTransfer.dropEffect = 'copy' } catch (error) {}
          if (!dragging) setDragging(true)
        },
        onDragLeave: function (event) {
          if (!claimFileDrag(event)) return
          var related = event.relatedTarget
          var current = event.currentTarget
          if (related && current && typeof current.contains === 'function' && current.contains(related)) return
          setDragging(false)
        },
        onDrop: function (event) {
          if (!isFileDrag(event)) return
          event.preventDefault()
          try { event.stopPropagation() } catch (error) {}
          setDragging(false)
          var transfer = event.dataTransfer
          var dropped = transfer && transfer.files && transfer.files.length ? transfer.files[0] : null
          if (dropped) chooseFile(dropped)
        },
      }

      // ---- review selection / options -----------------------------------
      function toggleRow(index) {
        setBranchChoice('')
        setFileError(null)
        setSelected(function (previous) {
          var has = previous.indexOf(index) !== -1
          var next = has ? previous.filter(function (x) { return x !== index }) : previous.concat([index])
          next.sort(function (a, b) { return a - b })
          return next
        })
      }

      function selectAllFiltered() {
        var additions = []
        for (var i = 0; i < filteredRows.length; i++) {
          var row = filteredRows[i]
          if (row && !row.imported && typeof row.index === 'number') additions.push(row.index)
        }
        setBranchChoice('')
        setFileError(null)
        setSelected(function (previous) {
          var next = previous.slice()
          for (var j = 0; j < additions.length; j++) if (next.indexOf(additions[j]) === -1) next.push(additions[j])
          next.sort(function (a, b) { return a - b })
          return next
        })
      }

      function clearSelection() {
        setBranchChoice('')
        setFileError(null)
        setSelected([])
      }

      function updateOption(key, value) {
        setFileError(null)
        setOptions(function (previous) {
          var next = Object.assign({}, previous)
          next[key] = value
          return next
        })
      }

      function onWorkspaceChange(event) {
        var value = event && event.target ? event.target.value : ''
        setWorkspaceChoice(value || undefined)
      }

      function onBranchChange(event) {
        var value = event && event.target ? event.target.value : ''
        setBranchChoice(value || '')
      }

      function buildRunParams() {
        if (!workspace) return { error: tf(t, 'review.noWorkspace') }
        if (!inspectValue) return { error: tf(t, 'review.importEmpty') }
        if (!selectedSorted.length) return { error: tf(t, 'review.importEmpty') }
        if (tailInvalid) return { error: tf(t, 'review.tailInvalid') }
        var picks = selectedSorted.slice()
        var singleRow = picks.length === 1 ? rowMap[picks[0]] : null
        var activeBranchRow = singleRow && inspectValue.kind === 'zip' && Array.isArray(singleRow.branches) && singleRow.branches.length > 1 ? singleRow : null
        var chosenBranch = ''
        if (activeBranchRow && branchChoice) {
          for (var i = 0; i < activeBranchRow.branches.length; i++) {
            if (activeBranchRow.branches[i] && String(activeBranchRow.branches[i].leafId) === String(branchChoice)) { chosenBranch = String(branchChoice); break }
          }
        }
        var built = {}
        if (tailRaw !== '') built.tail = Number(tailRaw)
        var fromMatchRaw = typeof options.fromMatch === 'string' ? options.fromMatch : ''
        if (singleRow && inspectValue.kind !== 'zip' && fromMatchRaw.trim() !== '') built.fromMatch = fromMatchRaw
        if (options.keepInterrupted) built.keepInterrupted = true
        if (options.textOnly) built.textOnly = true
        if (allowDuplicateEffective) built.allowDuplicate = true
        if (chosenBranch !== '') {
          built.branch = chosenBranch
          built.branchLeafId = chosenBranch
        }
        return {
          params: {
            picks: picks,
            options: built,
            workspaceId: workspace.workspaceId,
            branchChoice: chosenBranch,
            workspaceLabel: workspaceLabel(workspace),
          },
        }
      }

      function startRun(run) {
        abortRequest()
        var controller = new AbortController()
        requestRef.current = controller
        runRef.current = run
        runActiveRef.current = true
        tokenStaleRef.current = true
        pendingRetryRef.current = false
        setFileError(null)
        setErrorState(null)
        setResult(null)
        setRunState(initialRunState())
        setPhase('running')
        var requestBody = { token: run.token, workspaceId: run.workspaceId, picks: run.picks, options: run.options }
        streamImport(requestBody, {
          signal: controller.signal,
          onLine: function (line) {
            if (requestRef.current === controller && mountedRef.current) handleStreamLine(line)
          },
        }).then(function (response) {
          if (controller.signal.aborted || requestRef.current !== controller || !mountedRef.current) return
          requestRef.current = null
          runActiveRef.current = false
          if (response && response.cancelled) return
          if (!response || response.ok !== true) {
            var error = response && response.error ? response.error : { reason: 'transport', message: 'the import stream failed' }
            finalizeFailure(error)
            return
          }
          finalizeOutcome(response.outcome || { ok: false, error: { reason: 'invalid-json', message: '' } })
        }, function (error) {
          if (controller.signal.aborted || requestRef.current !== controller || !mountedRef.current) return
          requestRef.current = null
          runActiveRef.current = false
          finalizeFailure({ reason: 'transport', message: errMessage(error) })
        })
      }

      function handleStreamLine(line) {
        if (!line || typeof line !== 'object') return
        if (line.type === 'start') {
          var total = typeof line.total === 'number' && line.total >= 0 ? line.total : (Array.isArray(line.picks) ? line.picks.length : 0)
          patchRun(function (previous) {
            return {
              started: { workspaceId: line.workspaceId || '', workspaceName: line.workspaceName || '', total: total },
              progress: { done: 0, total: total, current: null },
            }
          })
        } else if (line.type === 'progress') {
          patchRun(function (previous) {
            var total = typeof line.total === 'number' ? line.total : previous.progress.total
            var current = line.current && typeof line.current === 'object' ? line.current : null
            return {
              progress: {
                done: typeof line.done === 'number' ? line.done : previous.progress.done,
                total: total,
                current: current,
              },
            }
          })
        } else if (line.type === 'item') {
          patchRun(function (previous) { return { items: previous.items.concat([line]) } })
        } else if (line.type === 'stopped') {
          var mode = line.mode === 'discard' ? 'discard' : 'keep'
          patchRun({ stoppedMode: mode, stopPanelOpen: false, stopPending: null, stopError: null, stopInfo: null })
        }
      }

      function refreshNow() {
        if (refreshSessions) { try { refreshSessions() } catch (error) {} }
      }

      function finalizeOutcome(outcome) {
        var o = outcome && typeof outcome === 'object' ? outcome : {}
        if (o.ok === true) {
          var v = o.value && typeof o.value === 'object' ? o.value : {}
          var discarded = v.stopped === 'discard' || (Array.isArray(v.discarded) && v.discarded.length > 0 && v.stopped !== 'keep')
          refreshNow()
          if (discarded) {
            setResult(normalizeDiscarded({ removed: Array.isArray(v.discarded) ? v.discarded : [], rollbackFailed: v.rollbackFailed, message: v.message }))
          } else {
            setResult(normalizeSuccess(v))
            if (refreshSoon) { try { refreshSoon(700) } catch (error) {} }
          }
          patchRun({ stopPanelOpen: false, stopPending: null, stopError: null, stoppedMode: null })
          setPhase('done')
          return
        }
        var error = normalizeError(o.error)
        if (error.reason === 'stopped-discarded') {
          refreshNow()
          if (refreshSoon) { try { refreshSoon(700) } catch (error2) {} }
          setResult(normalizeDiscarded(error))
          patchRun({ stopPanelOpen: false, stopPending: null, stopError: null, stoppedMode: null })
          setPhase('done')
          return
        }
        finalizeFailure(error)
      }

      function finalizeFailure(error) {
        runActiveRef.current = false
        refreshNow()
        patchRun({ stopPanelOpen: false, stopPending: null, stopError: null })
        setErrorState({ error: normalizeError(error), retry: 'import' })
        setPhase('error')
      }

      function openStopPanel() {
        patchRun({ stopPanelOpen: true, stopError: null })
      }

      function dismissStopPanel() {
        if (runState.stopPending) return
        patchRun({ stopPanelOpen: false, stopError: null })
      }

      function requestStop(mode) {
        if (runState.stopPending || runState.stoppedMode) return
        var controller = requestRef.current
        if (!controller || controller.signal.aborted) {
          patchRun({ stopPanelOpen: false, stopInfo: 'not-running', stopError: null })
          return
        }
        patchRun({ stopPending: mode, stopError: null })
        postStop(mode, { signal: controller.signal }).then(function (response) {
          if (!mountedRef.current) return
          if (response && response.cancelled) return
          if (response && response.ok === true) return
          var error = normalizeError(response && response.error)
          if (error.reason === 'not-running') {
            patchRun({ stopPending: null, stopPanelOpen: false, stopInfo: 'not-running', stopError: null })
            return
          }
          patchRun({ stopPending: null, stopError: error })
        }, function (error) {
          if (!mountedRef.current) return
          patchRun({ stopPending: null, stopError: { reason: 'transport', message: errMessage(error) } })
        })
      }

      function beginImport() {
        if (!inspectValue || !file) return
        var built = buildRunParams()
        if (built.error) { setFileError(built.error); return }
        setFileError(null)
        if (tokenStaleRef.current) { reinspectAndRun(built.params); return }
        startRun(Object.assign({ token: inspectValue.token }, built.params))
      }

      function retryFromError() {
        var current = errorState
        if (!current) return
        if (current.retry === 'inspect') {
          if (file) startInspectFresh(file)
          else resetToIdle()
          return
        }
        if (file && runRef.current) { reinspectAndRun(runRef.current); return }
        if (file && inspectValue) {
          var built = buildRunParams()
          if (built.error) { setErrorState({ error: { reason: 'invalid-argument', message: built.error }, retry: 'import' }); return }
          reinspectAndRun(built.params)
          return
        }
        resetToIdle()
      }

      function backToReview() {
        setErrorState(null)
        tokenStaleRef.current = true
        setFileError(null)
        setPhase('review')
      }

      // ---- render helpers ------------------------------------------------
      function renderHeader() {
        return h('div', { className: 'ddi-header' },
          h('h2', { className: 'ddi-title', id: titleId }, tf(t, 'dialog.title')),
          h('button', {
            type: 'button',
            className: 'ddi-close',
            'aria-label': tf(t, 'dialog.close'),
            title: tf(t, 'dialog.close'),
            onClick: closeDialog,
          }, svgIcon('close', 16))
        )
      }

      function renderFileCard(opts) {
        var o = opts || {}
        var fileName = (file && file.name) || (inspectValue && inspectValue.fileName) || 'export'
        var kind = inspectValue && inspectValue.kind ? inspectValue.kind : (isZipFile(file) ? 'zip' : 'json')
        var meta = []
        meta.push(tf(t, kind === 'zip' ? 'review.kind.zip' : 'review.kind.json'))
        if (file && typeof file.size === 'number') meta.push(fileSizeText(file.size))
        if (inspectValue && rows.length) meta.push(tf(t, 'review.rowsCount', { count: String(rows.length) }))
        var body = h(React.Fragment, null,
          h('span', { className: 'ddi-file-icon', 'aria-hidden': 'true' }, svgIcon('file', 18)),
          h('div', { className: 'ddi-file-text' },
            h('span', { className: 'ddi-file-name', title: fileName }, fileName),
            h('span', { className: 'ddi-file-meta' }, meta.join(' · '))
          )
        )
        if (o.replaceable) {
          return h('div', Object.assign({ className: cx('ddi-file', 'ddi-file-replaceable', dragging && 'ddi-dragging') }, dragHandlers),
            h('div', { className: cx('ddi-file-row', dragging && 'ddi-concealed') },
              body,
              h('button', { type: 'button', className: 'ddi-btn ddi-btn-outline ddi-btn-sm ddi-file-action', onClick: pickFile }, tf(t, 'dialog.changeFile'))
            ),
            dragging ? h('div', { className: 'ddi-replace-hint' }, svgIcon('upload', 18), h('span', { className: 'ddi-drop-title' }, tf(t, 'dialog.replaceHint'))) : null
          )
        }
        return h('div', { className: 'ddi-file' }, h('div', { className: 'ddi-file-row' }, body))
      }

      function renderDropZone() {
        return h('button', Object.assign({
          type: 'button',
          className: cx('ddi-drop', dragging && 'ddi-dragging'),
          'data-ddi': 'drop',
          'data-modal-autofocus': 'true',
          'aria-describedby': hintId,
          onClick: pickFile,
        }, dragHandlers),
          h('span', { className: 'ddi-drop-icon', 'aria-hidden': 'true' }, svgIcon('upload', 22)),
          h('span', { className: 'ddi-drop-title' }, tf(t, dragging ? 'dialog.dropActive' : 'dialog.drop')),
          h('span', { className: 'ddi-drop-hint', id: hintId }, tf(t, 'dialog.dropHint'))
        )
      }

      function renderHiddenInput() {
        return h('input', {
          ref: fileInputRef,
          'data-ddi': 'file-input',
          className: 'ddi-hidden-input',
          type: 'file',
          accept: '.json,.zip,application/json,application/zip,application/x-zip-compressed',
          'aria-label': tf(t, 'dialog.fileInput'),
          tabIndex: -1,
          onChange: handleFileInputChange,
        })
      }

      function renderPickRow(row) {
        if (!row) return null
        var index = typeof row.index === 'number' ? row.index : 0
        var picked = !!selectedSet[index]
        var mark = row.imported && typeof row.imported === 'object' ? row.imported : null
        var changed = mark ? contentChanged(row, mark) : false
        var title = row.title ? String(row.title) : tf(t, 'review.untitled')
        var meta = []
        if (typeof row.turns === 'number') meta.push(tf(t, 'review.turns', { count: String(row.turns) }))
        if (typeof row.messages === 'number') meta.push(tf(t, 'review.messages', { count: String(row.messages) }))
        var date = fmtDate(row.updatedAt !== undefined && row.updatedAt !== null ? row.updatedAt : row.createdAt)
        if (date) meta.push(date)
        var est = row.estimate && typeof row.estimate === 'object' ? row.estimate : null
        var tokens = est && typeof est.tokens === 'number' ? est.tokens : (typeof row.estimatedTokens === 'number' ? row.estimatedTokens : null)
        if (tokens !== null) meta.push(tf(t, 'review.tokensShort', { tokens: formatTokens(tokens) }))
        if (Array.isArray(row.branches) && row.branches.length > 1) meta.push(tf(t, 'review.branchesCount', { count: String(row.branches.length) }))
        var markParts = []
        if (mark) {
          markParts.push(tf(t, 'review.imported'))
          var ws = importedWorkspaceLabel(mark, workspaces)
          if (ws) markParts.push(ws)
          var idate = fmtDate(mark.importedAt)
          if (idate) markParts.push(tf(t, 'review.importedDate', { date: idate }))
        }
        return h('label', { key: 'row-' + String(index), className: cx('ddi-pick', picked && 'ddi-picked'), 'data-ddi': 'pick', 'data-row-index': String(index) },
          h('input', {
            type: 'checkbox',
            className: 'ddi-check',
            checked: picked,
            onChange: function () { toggleRow(index) },
            'aria-label': tf(t, 'review.pickLabel', { index: String(index + 1), title: title }),
          }),
          h('span', { className: 'ddi-pick-num', 'aria-hidden': 'true' }, '#' + String(index + 1)),
          h('span', { className: 'ddi-pick-body' },
            h('span', { className: 'ddi-pick-line' },
              h('span', { className: 'ddi-pick-title', title: title }, title),
              mark ? h('span', { className: 'ddi-badge ddi-badge-imported' }, tf(t, 'review.imported')) : null,
              changed ? h('span', { className: 'ddi-badge ddi-badge-warn' }, tf(t, 'review.contentChanged')) : null
            ),
            h('span', { className: 'ddi-pick-meta' }, meta.join(' · ')),
            markParts.length ? h('span', { className: 'ddi-pick-meta ddi-pick-imported-meta' }, markParts.join(' · ')) : null,
            mark && picked ? h('span', { className: 'ddi-pick-note' }, tf(t, 'review.willCreateDuplicate')) : null
          )
        )
      }

      function renderWorkspaceField() {
        var id = idsBase + '-workspace'
        return h('div', { className: 'ddi-field' },
          h('label', { className: 'ddi-label', htmlFor: id }, tf(t, 'dialog.workspace')),
          workspaces.length === 0
            ? h('p', { className: 'ddi-inline-error', role: 'alert' }, svgIcon('warn', 14), h('span', null, tf(t, 'dialog.noWorkspaces')))
            : h('div', { className: 'ddi-select-wrap' },
                h('select', { id: id, className: 'ddi-select', 'data-ddi': 'workspace', value: effectiveWorkspaceId || '', onChange: onWorkspaceChange },
                  workspaces.map(function (w) {
                    return h('option', { key: String(w.workspaceId), value: String(w.workspaceId) }, workspaceLabel(w))
                  })
                ),
                h('span', { className: 'ddi-select-chevron', 'aria-hidden': 'true' }, svgIcon('chevron', 14))
              ),
          workspace && workspace.path ? h('p', { className: 'ddi-hint' }, tf(t, 'review.workspacePath', { path: String(workspace.path) })) : null
        )
      }

      function renderBranchField() {
        if (!branchRow) return null
        var id = idsBase + '-branch'
        var branches = branchRow.branches || []
        var currentBranch = null
        for (var i = 0; i < branches.length; i++) if (branches[i] && branches[i].isCurrent) { currentBranch = branches[i]; break }
        var currentCount = currentBranch && typeof currentBranch.messageCount === 'number' ? String(currentBranch.messageCount) : ''
        var selectOptions = [
          h('option', { key: 'branch-current', value: '' }, currentCount !== '' ? tf(t, 'review.branchCurrent', { count: currentCount }) : tf(t, 'review.branchCurrentPlain')),
        ]
        for (var j = 0; j < branches.length; j++) {
          var branch = branches[j]
          if (!branch) continue
          var tags = []
          if (branch.isCurrent) tags.push(tf(t, 'review.branchTagCurrent'))
          if (branch.isLatest) tags.push(tf(t, 'review.branchTagLatest'))
          if (branch.isLongest) tags.push(tf(t, 'review.branchTagLongest'))
          var label = tf(t, 'review.branchOption', {
            index: String(branch.index !== undefined && branch.index !== null ? branch.index : branch.leafId),
            count: String(branch.messageCount !== undefined && branch.messageCount !== null ? branch.messageCount : '?'),
          })
          if (tags.length) label += ' · ' + tags.join('/')
          selectOptions.push(h('option', { key: 'branch-' + String(branch.leafId), value: String(branch.leafId) }, label))
        }
        return h('div', { className: 'ddi-field' },
          h('label', { className: 'ddi-label', htmlFor: id }, tf(t, 'review.branch')),
          h('div', { className: 'ddi-select-wrap' },
            h('select', { id: id, className: 'ddi-select', 'data-ddi': 'branch', value: branchValue, onChange: onBranchChange }, selectOptions),
            h('span', { className: 'ddi-select-chevron', 'aria-hidden': 'true' }, svgIcon('chevron', 14))
          ),
          h('p', { className: 'ddi-hint' }, tf(t, 'review.branchNote'))
        )
      }

      function renderAdvanced() {
        return h('div', { className: 'ddi-advanced' },
          h('button', {
            type: 'button',
            className: 'ddi-advanced-toggle',
            'data-ddi': 'advanced-toggle',
            'aria-expanded': advancedOpen ? 'true' : 'false',
            onClick: function () { setAdvancedOpen(function (v) { return !v }) },
          },
            h('span', null, tf(t, advancedOpen ? 'review.advancedHide' : 'review.advanced')),
            h('span', { className: cx('ddi-advanced-chevron', advancedOpen && 'ddi-advanced-open'), 'aria-hidden': 'true' }, svgIcon('chevron', 14))
          ),
          advancedOpen ? h('div', { className: 'ddi-advanced-body' },
            h('div', { className: 'ddi-field' },
              h('label', { className: 'ddi-label', htmlFor: idsBase + '-tail' }, tf(t, 'review.tail')),
              h('input', {
                id: idsBase + '-tail',
                type: 'number',
                min: 1,
                step: 1,
                inputMode: 'numeric',
                className: 'ddi-input ddi-input-narrow',
                'data-ddi': 'tail',
                placeholder: tf(t, 'review.tailPlaceholder'),
                value: options.tail,
                onChange: function (event) { updateOption('tail', event && event.target ? event.target.value : '') },
              }),
              tailInvalid ? h('p', { className: 'ddi-inline-error', role: 'alert' }, tf(t, 'review.tailInvalid')) : null
            ),
            fromMatchVisible ? h('div', { className: 'ddi-field' },
              h('label', { className: 'ddi-label', htmlFor: idsBase + '-from-match' }, tf(t, 'review.fromMatch')),
              h('input', {
                id: idsBase + '-from-match',
                type: 'text',
                className: 'ddi-input',
                'data-ddi': 'from-match',
                placeholder: tf(t, 'review.fromMatchPlaceholder'),
                value: options.fromMatch,
                onChange: function (event) { updateOption('fromMatch', event && event.target ? event.target.value : '') },
              })
            ) : null,
            h('label', { className: 'ddi-check-row' },
              h('input', { type: 'checkbox', checked: !!options.keepInterrupted, onChange: function (event) { updateOption('keepInterrupted', !!(event && event.target && event.target.checked)) } }),
              h('span', null, tf(t, 'review.keepInterrupted'))
            ),
            h('label', { className: 'ddi-check-row' },
              h('input', { type: 'checkbox', checked: !!options.textOnly, onChange: function (event) { updateOption('textOnly', !!(event && event.target && event.target.checked)) } }),
              h('span', null, tf(t, 'review.textOnly'))
            ),
            h('label', { className: 'ddi-check-row' },
              h('input', {
                type: 'checkbox',
                checked: allowDuplicateEffective,
                disabled: hasImportedSelected,
                onChange: function (event) {
                  if (hasImportedSelected) return
                  updateOption('allowDuplicate', !!(event && event.target && event.target.checked))
                },
              }),
              h('span', null, tf(t, 'review.allowDuplicate'))
            ),
            hasImportedSelected ? h('p', { className: 'ddi-hint' }, tf(t, 'review.allowDuplicateForced')) : null
          ) : null
        )
      }

      function renderEstimateBlock() {
        if (!selectedRows.length) return null
        var sum = estimateSummary
        var line
        if (sum.hasTokens) {
          line = tf(t, 'review.estimateLine', { count: String(selectedRows.length), messages: String(sum.messages), tokens: formatTokens(sum.tokens) })
        } else {
          line = tf(t, 'review.estimateLineChars', { count: String(selectedRows.length), messages: String(sum.messages), characters: formatTokens(sum.characters) })
        }
        if (sum.hasCost) line += tf(t, 'review.estimateCost', { cost: formatCost(sum.cost, sum.currency) })
        return h('div', { className: 'ddi-estimate' },
          h('p', { className: 'ddi-estimate-line' }, line),
          h('p', { className: 'ddi-hint' }, tf(t, 'review.estimateNote'))
        )
      }

      function renderNotes() {
        var notes = []
        if (hasImportedSelected) notes.push({ warn: true, text: tf(t, 'review.duplicateWarn') })
        else notes.push({ warn: false, text: tf(t, 'review.importedDefaultNote') })
        notes.push({ warn: false, text: tf(t, 'review.oneTimeNote') })
        notes.push({ warn: false, text: tf(t, 'review.repeatNote') })
        return h('div', { className: 'ddi-notes' },
          notes.map(function (note, i) {
            return h('p', { key: 'note-' + String(i), className: cx('ddi-note', note.warn && 'ddi-warn') },
              svgIcon(note.warn ? 'warn' : 'info', 13),
              h('span', null, note.text)
            )
          })
        )
      }

      function renderStopPanel() {
        var pendingMode = runState.stopPending || runState.stoppedMode
        var busy = !!runState.stopPending || !!runState.stoppedMode
        var stopErr = runState.stopError
        return h('div', { className: 'ddi-stop-panel', role: 'group', 'aria-label': tf(t, 'stop.title') },
          h('p', { className: 'ddi-stop-title' }, tf(t, 'stop.title')),
          pendingMode === 'keep' ? h('p', { className: 'ddi-progress-text', role: 'status' }, tf(t, 'stop.pendingKeep')) : null,
          pendingMode === 'discard' ? h('p', { className: 'ddi-progress-text', role: 'status' }, tf(t, 'stop.pendingDiscard')) : null,
          h('button', { type: 'button', className: 'ddi-stop-choice', 'data-ddi': 'stop-continue', 'data-modal-autofocus': 'true', disabled: busy, onClick: dismissStopPanel },
            h('span', { className: 'ddi-stop-choice-title' }, tf(t, 'stop.continue')),
            h('span', { className: 'ddi-stop-choice-hint' }, tf(t, 'stop.continueHint'))
          ),
          h('button', { type: 'button', className: 'ddi-stop-choice', 'data-ddi': 'stop-keep', disabled: busy, onClick: function () { requestStop('keep') } },
            h('span', { className: 'ddi-stop-choice-title' }, tf(t, 'stop.keep')),
            h('span', { className: 'ddi-stop-choice-hint' }, tf(t, 'stop.keepHint'))
          ),
          h('button', { type: 'button', className: 'ddi-stop-choice ddi-stop-choice-danger', 'data-ddi': 'stop-discard', disabled: busy, onClick: function () { requestStop('discard') } },
            h('span', { className: 'ddi-stop-choice-title' }, tf(t, 'stop.discard')),
            h('span', { className: 'ddi-stop-choice-hint' }, tf(t, 'stop.discardHint'))
          ),
          stopErr ? h('p', { className: 'ddi-inline-error', role: 'alert' }, svgIcon('warn', 14), h('span', null, tf(t, 'stop.requestFailed', { message: errorText(stopErr, t) }))) : null
        )
      }

      function renderRunningBody() {
        var started = runState.started
        var progress = runState.progress || { done: 0, total: 0, current: null }
        var total = typeof progress.total === 'number' && progress.total > 0 ? progress.total : (started && started.total ? started.total : 0)
        var doneFromItems = Array.isArray(runState.items) ? runState.items.length : 0
        var done = total > 0 ? Math.min(total, Math.max(typeof progress.done === 'number' ? progress.done : 0, doneFromItems)) : doneFromItems
        var current = progress.current && typeof progress.current === 'object' ? progress.current : null
        var currentRow = runRowFor(current, runRef.current, rows)
        var currentTitle = current ? (current.title || (currentRow && currentRow.title) || current.conversationId || '') : ''
        var wsName = (started && started.workspaceName) || (runRef.current && runRef.current.workspaceLabel) || workspaceLabel(workspace)
        var statusText
        if (runState.stoppedMode === 'keep') statusText = tf(t, 'stop.stoppingKeep')
        else if (runState.stoppedMode === 'discard') statusText = tf(t, 'stop.stoppingDiscard')
        else if (runState.stopPending === 'keep') statusText = tf(t, 'stop.pendingKeep')
        else if (runState.stopPending === 'discard') statusText = tf(t, 'stop.pendingDiscard')
        else if (runState.stopInfo === 'not-running') statusText = tf(t, 'stop.notRunning')
        else if (total > 0) statusText = tf(t, 'progress.count', { done: String(done), total: String(total) })
        else statusText = tf(t, 'progress.preparing')
        var currentLine = ''
        if (current && currentTitle) {
          var phaseText = current.phase === 'writing' ? tf(t, 'progress.phase.writing') : current.phase === 'attaching' ? tf(t, 'progress.phase.attaching') : tf(t, 'progress.phase.other')
          currentLine = tf(t, 'progress.currentPhase', { title: currentTitle, phase: phaseText })
        }
        var logItems = Array.isArray(runState.items) ? runState.items : []
        return h('div', { className: 'ddi-stack' },
          renderFileCard({}),
          wsName ? h('p', { className: 'ddi-hint', role: 'status' }, tf(t, 'progress.target', { workspace: wsName })) : null,
          h('div', { className: 'ddi-progress-block' },
            h('p', { className: 'ddi-progress-text', role: 'status' }, statusText),
            progressBar({ done: done, total: total, label: statusText }),
            currentLine ? h('p', { className: 'ddi-progress-text' }, currentLine) : null
          ),
          logItems.length ? h('div', { className: 'ddi-section' },
            h('p', { className: 'ddi-section-title' }, tf(t, 'progress.items')),
            h('div', { className: 'ddi-log' },
              logItems.map(function (item, i) {
                var row = runRowFor(item, runRef.current, rows)
                var title = (item && (item.title || (row && row.title) || item.conversationId)) || tf(t, 'review.untitled')
                var importedItem = item && item.status === 'imported'
                var statusLabel = importedItem ? tf(t, 'progress.item.imported') : tf(t, 'progress.item.skipped')
                return h('div', { className: 'ddi-log-item', key: 'item-' + String(i) },
                  h('span', { className: 'ddi-log-title', title: String(title) }, String(title)),
                  h('span', { className: cx('ddi-badge ddi-log-status', importedItem ? 'ddi-badge-success' : 'ddi-badge-error'), title: importedItem ? '' : skipReasonText(item, t) }, statusLabel)
                )
              })
            )
          ) : null,
          runState.stopPanelOpen ? renderStopPanel() : null,
          runState.stopPanelOpen ? null : h('p', { className: 'ddi-hint' }, tf(t, 'progress.closeHint'))
        )
      }

      function renderSkipItem(skip, index) {
        var item = skip && typeof skip === 'object' ? skip : { title: String(skip || ''), reason: '' }
        var title = item.title || item.conversationId || tf(t, 'review.untitled')
        var orphan = item.orphanSessionId || (item.orphan && idOf(item.orphan)) || ''
        return h('div', { className: 'ddi-skip', key: 'skip-' + String(index) },
          h('span', { className: 'ddi-skip-title' }, String(title)),
          h('span', { className: 'ddi-skip-reason' }, skipReasonText(item, t)),
          orphan ? h('span', { className: 'ddi-skip-detail' }, tf(t, 'done.orphanNote', { id: String(orphan) })) : null
        )
      }

      function renderWarnings(list, keyPrefix) {
        return h('div', { className: 'ddi-warnings', key: keyPrefix || 'warnings' },
          h('p', { className: 'ddi-section-title' }, tf(t, 'done.warnings')),
          list.map(function (warning, i) {
            return h('p', { className: 'ddi-note ddi-warn', key: String(i) },
              svgIcon('warn', 13),
              h('span', null, String(warning))
            )
          })
        )
      }

      function renderAttachmentsBlock(attachments, keyPrefix) {
        var a = attachments || {}
        var saved = typeof a.saved === 'number' ? a.saved : 0
        var omitted = typeof a.omitted === 'number' ? a.omitted : 0
        var failed = Array.isArray(a.failed) ? a.failed : []
        if (!saved && !omitted && !failed.length && a.mode !== 'text-only' && a.mode !== 'metadata') return null
        var nodes = []
        nodes.push(h('p', { className: 'ddi-hint', key: 'summary' }, tf(t, 'done.attachments', { saved: String(saved), omitted: String(omitted), failed: String(failed.length) })))
        if (failed.length) {
          var names = failed.map(function (fail) {
            if (fail && typeof fail === 'object') return (fail.name || fail.file || '?') + (fail.reason ? ' (' + String(fail.reason) + ')' : '')
            return String(fail)
          }).join(', ')
          nodes.push(h('p', { className: 'ddi-note ddi-warn', key: 'failed' }, svgIcon('warn', 13), h('span', null, tf(t, 'done.attachmentsFailed', { names: names }))))
        }
        return h('div', { className: 'ddi-section', key: keyPrefix || 'attachments' }, nodes)
      }

      function renderEstimateResult(estimate, keyPrefix) {
        if (!estimate || typeof estimate !== 'object') return null
        var label = estimate.label ? String(estimate.label) : ''
        if (!label) {
          if (typeof estimate.tokens === 'number') {
            label = tf(t, 'review.tokensShort', { tokens: formatTokens(estimate.tokens) })
            if (typeof estimate.cost === 'number') label += tf(t, 'review.estimateCost', { cost: formatCost(estimate.cost, estimate.currency) })
          } else {
            return null
          }
        }
        return h('div', { className: 'ddi-section', key: keyPrefix || 'estimate' },
          h('p', { className: 'ddi-hint' }, tf(t, 'done.estimate', { label: label })),
          h('p', { className: 'ddi-hint' }, tf(t, 'done.estimateNote'))
        )
      }

      function renderDoneBody() {
        var r = result || { kind: 'imported', count: 0, created: [], skipped: [], workspaceName: '', warnings: [], rollbackFailed: [], orphans: [] }
        var wsName = r.workspaceName || doneWorkspaceName || tf(t, 'review.untitled')
        var titleKey = 'done.title.imported'
        var iconName = 'check'
        var iconClass = 'ddi-result-icon'
        var content = []

        if (r.kind === 'discarded') {
          titleKey = 'done.title.discarded'
          iconName = 'warn'
          iconClass = 'ddi-result-icon ddi-result-icon-warn'
          var removedCount = typeof r.count === 'number' ? r.count : (Array.isArray(r.removed) ? r.removed.length : 0)
          content.push(h('p', { className: 'ddi-result-sub', key: 'discarded-summary' }, removedCount > 0 ? tfPlural(t, 'done.discarded', removedCount, { count: String(removedCount) }) : tf(t, 'done.discardedNone')))
          content.push(h('p', { className: 'ddi-hint', key: 'discarded-files' }, tf(t, 'done.discardFilesNote')))
          if (Array.isArray(r.rollbackFailed) && r.rollbackFailed.length) {
            content.push(h('p', { className: 'ddi-inline-error', key: 'rollback-failed', role: 'alert' },
              svgIcon('warn', 14),
              h('span', null, tf(t, 'done.rollbackFailed', { ids: r.rollbackFailed.map(idOf).filter(Boolean).join(', ') }))
            ))
          }
        } else {
          if (r.kind === 'stopped-keep') {
            titleKey = 'done.title.stopped'
            content.push(h('p', { className: 'ddi-result-sub', key: 'stopped-summary' }, r.count > 0
              ? tfPlural(t, 'done.stoppedKeep', r.count, { count: String(r.count), name: wsName })
              : tf(t, 'done.stoppedKeepNone')))
          } else {
            content.push(h('p', { className: 'ddi-result-sub', key: 'imported-summary' }, tfPlural(t, 'done.imported', r.count, { count: String(r.count), name: wsName })))
          }
          if (Array.isArray(r.skipped) && r.skipped.length) {
            content.push(h('div', { className: 'ddi-section', key: 'skipped' },
              h('p', { className: 'ddi-section-title' }, tfPlural(t, 'done.skipped', r.skipped.length, { count: String(r.skipped.length) })),
              h('div', { className: 'ddi-skips' }, r.skipped.map(function (skip, i) { return renderSkipItem(skip, i) }))
            ))
          }
          if (Array.isArray(r.warnings) && r.warnings.length) content.push(renderWarnings(r.warnings, 'warnings'))
          var attachmentsBlock = renderAttachmentsBlock(r.attachments, 'attachments')
          if (attachmentsBlock) content.push(attachmentsBlock)
          var estimateBlock = renderEstimateResult(r.estimate, 'estimate')
          if (estimateBlock) content.push(estimateBlock)
          if (r.ledger && r.ledger.updated === false) {
            content.push(h('p', { className: 'ddi-inline-error', key: 'ledger-error', role: 'alert' },
              svgIcon('warn', 14),
              h('span', null, tf(t, 'done.ledgerError', { error: r.ledger.error ? String(r.ledger.error) : tf(t, 'error.unknown', { message: '' }) }))
            ))
          }
          if (Array.isArray(r.orphans) && r.orphans.length) {
            content.push(h('p', { className: 'ddi-note ddi-warn', key: 'orphans' },
              svgIcon('warn', 13),
              h('span', null, tf(t, 'done.orphansNote', { count: String(r.orphans.length) }))
            ))
          }
        }
        return h('div', { className: 'ddi-result', 'data-ddi': 'done' },
          h('div', { className: 'ddi-result-head' },
            h('span', { className: iconClass, 'aria-hidden': 'true' }, svgIcon(iconName, 20)),
            h('div', { className: 'ddi-result-text', role: 'status' },
              h('p', { className: 'ddi-result-title' }, tf(t, titleKey)),
              content
            )
          )
        )
      }

      function renderErrorBody() {
        var current = errorState || { error: { reason: 'unknown', message: '' }, retry: 'inspect' }
        var error = current.error || { reason: 'unknown', message: '' }
        var message = errorText(error, t)
        var detail = errorDetail(error)
        return h('div', { className: 'ddi-error-block', 'data-ddi': 'error', role: 'alert' },
          h('span', { className: 'ddi-error-icon', 'aria-hidden': 'true' }, svgIcon('error', 20)),
          h('div', { className: 'ddi-error-text' },
            h('p', { className: 'ddi-error-title' }, tf(t, 'error.title')),
            h('p', { className: 'ddi-error-message' }, message),
            detail ? h('p', { className: 'ddi-error-detail' }, detail) : null
          )
        )
      }

      function renderBody() {
        if (phase === 'idle') {
          return h('div', { className: 'ddi-stack' },
            renderDropZone(),
            fileError ? h('p', { className: 'ddi-inline-error', role: 'alert' }, svgIcon('warn', 14), h('span', null, fileError)) : null,
            h('p', { className: 'ddi-hint' }, tf(t, 'dialog.idleNote'))
          )
        }
        if (phase === 'inspecting') {
          var pct = typeof inspectProgress === 'number' && isFinite(inspectProgress) ? Math.max(0, Math.min(100, Math.floor(inspectProgress * 100))) : null
          var text = pendingRetryRef.current
            ? tf(t, 'progress.reinspecting')
            : pct !== null && pct < 100
              ? tf(t, 'progress.uploading', { percent: String(pct) })
              : tf(t, 'progress.inspecting')
          return h('div', { className: 'ddi-stack', 'data-ddi': 'inspecting' },
            file ? renderFileCard({}) : null,
            h('div', { className: 'ddi-progress-block' },
              h('p', { className: 'ddi-progress-text', role: 'status' }, text),
              progressBar({ label: text })
            )
          )
        }
        if (phase === 'review') {
          return h('div', { className: 'ddi-stack ddi-review', 'data-ddi': 'review' },
            renderFileCard({ replaceable: true }),
            h('div', { className: 'ddi-toolbar' },
              h('div', { className: 'ddi-search' },
                h('input', {
                  type: 'text',
                  className: 'ddi-input ddi-search-input',
                  'data-ddi': 'search',
                  'data-modal-autofocus': 'true',
                  'aria-label': tf(t, 'review.searchLabel'),
                  placeholder: tf(t, 'review.searchPlaceholder'),
                  value: query,
                  onChange: function (event) { setQuery(event && event.target ? event.target.value : '') },
                }),
                query ? h('button', {
                  type: 'button',
                  className: 'ddi-search-clear',
                  'aria-label': tf(t, 'review.clearSearch'),
                  title: tf(t, 'review.clearSearch'),
                  onClick: function () { setQuery('') },
                }, svgIcon('close', 12)) : null
              )
            ),
            h('div', { className: 'ddi-selection-bar' },
              h('span', { className: 'ddi-selection-count', role: 'status' }, tf(t, 'review.selectedCount', { count: String(selectedRows.length), total: String(rows.length) })),
              query ? h('span', { className: 'ddi-selection-count' }, tf(t, 'review.shownCount', { count: String(filteredRows.length) })) : null,
              h('span', { className: 'ddi-spacer' }),
              h('button', {
                type: 'button',
                className: 'ddi-btn ddi-btn-ghost ddi-btn-sm',
                'data-ddi': 'select-all',
                title: tf(t, 'review.selectAllHint'),
                disabled: filteredRows.length === 0,
                onClick: selectAllFiltered,
              }, tf(t, 'review.selectAll')),
              h('button', {
                type: 'button',
                className: 'ddi-btn ddi-btn-ghost ddi-btn-sm',
                'data-ddi': 'clear-selection',
                disabled: selectedRows.length === 0,
                onClick: clearSelection,
              }, tf(t, 'review.clear'))
            ),
            h('div', { className: 'ddi-list' },
              filteredRows.length === 0
                ? h('p', { className: 'ddi-empty' }, rows.length === 0 ? tf(t, 'review.noRows') : tf(t, 'review.noMatches'))
                : h('div', { className: 'ddi-list-scroll' }, filteredRows.map(renderPickRow))
            ),
            renderWorkspaceField(),
            renderBranchField(),
            renderAdvanced(),
            renderEstimateBlock(),
            renderNotes(),
            fileError ? h('p', { className: 'ddi-inline-error', role: 'alert' }, svgIcon('warn', 14), h('span', null, fileError)) : null
          )
        }
        if (phase === 'running') return renderRunningBody()
        if (phase === 'done') return renderDoneBody()
        return renderErrorBody()
      }

      function renderFooter() {
        if (phase === 'idle') {
          return [h('button', { key: 'cancel', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'dialog.cancel'))]
        }
        if (phase === 'inspecting') {
          return [h('button', { key: 'cancel', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: cancelInspect }, tf(t, 'dialog.cancel'))]
        }
        if (phase === 'review') {
          return [
            h('button', { key: 'cancel', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'dialog.cancel')),
            h('button', { key: 'import', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-ddi': 'import-button', disabled: !canImport, onClick: beginImport }, tfPlural(t, 'review.import', selectedRows.length, { count: String(selectedRows.length) })),
          ]
        }
        if (phase === 'running') {
          var showStop = !runState.stopPanelOpen && !runState.stopPending && !runState.stoppedMode
          var buttons = [h('button', { key: 'close', type: 'button', className: 'ddi-btn ddi-btn-ghost', 'data-ddi': 'running-close', onClick: closeDialog }, tf(t, 'progress.close'))]
          if (showStop) {
            buttons.push(h('button', { key: 'stop', type: 'button', className: 'ddi-btn ddi-btn-outline', 'data-ddi': 'stop-open', 'data-modal-autofocus': 'true', onClick: openStopPanel }, tf(t, 'progress.stop')))
          }
          return buttons
        }
        if (phase === 'done') {
          return [
            h('button', { key: 'again', type: 'button', className: 'ddi-btn ddi-btn-outline', onClick: resetToIdle }, tf(t, 'done.again')),
            h('button', { key: 'done', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-ddi': 'done-button', 'data-modal-autofocus': 'true', onClick: closeDialog }, tf(t, 'done.done')),
          ]
        }
        var current = errorState || { error: { reason: 'unknown', message: '' }, retry: 'inspect' }
        var reason = current.error && current.error.reason ? current.error.reason : 'unknown'
        var canRetry = !!file
        if (current.retry === 'inspect') {
          var retryableInspect = canRetry && isRetryableInspectReason(reason)
          if (reason === 'forbidden' || !canRetry) {
            return [
              h('button', { key: 'close', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'error.close')),
              h('button', { key: 'reselect', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-modal-autofocus': 'true', onClick: resetToIdle }, tf(t, 'error.reselect')),
            ]
          }
          var inspectButtons = [h('button', { key: 'close', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'error.close'))]
          if (retryableInspect) {
            inspectButtons.push(h('button', { key: 'reselect', type: 'button', className: 'ddi-btn ddi-btn-outline', onClick: resetToIdle }, tf(t, 'error.reselect')))
            inspectButtons.push(h('button', { key: 'retry', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-ddi': 'retry', 'data-modal-autofocus': 'true', onClick: retryFromError }, tf(t, 'error.retry')))
          } else {
            inspectButtons.push(h('button', { key: 'reselect', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-modal-autofocus': 'true', onClick: resetToIdle }, tf(t, 'error.reselect')))
          }
          return inspectButtons
        }
        if (reason === 'forbidden' || !canRetry) {
          return [
            h('button', { key: 'close', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'error.close')),
            h('button', { key: 'reselect', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-modal-autofocus': 'true', onClick: resetToIdle }, tf(t, 'error.reselect')),
          ]
        }
        var importButtons = [h('button', { key: 'close', type: 'button', className: 'ddi-btn ddi-btn-ghost', onClick: closeDialog }, tf(t, 'error.close'))]
        if (inspectValue) {
          importButtons.push(h('button', { key: 'back', type: 'button', className: 'ddi-btn ddi-btn-outline', onClick: backToReview }, tf(t, 'error.backToReview')))
        }
        importButtons.push(h('button', { key: 'retry', type: 'button', className: 'ddi-btn ddi-btn-primary', 'data-ddi': 'retry', 'data-modal-autofocus': 'true', onClick: retryFromError }, tf(t, 'error.retryImport')))
        return importButtons
      }

      // ---- dialog / portal ----------------------------------------------
      var overlay = h('div', {
        className: 'ddi-overlay',
        onMouseDown: function (event) {
          if (event && event.target === event.currentTarget) closeDialog()
        },
      },
        h('div', {
          className: 'ddi-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          tabIndex: -1,
          ref: dialogRef,
        },
          renderHeader(),
          renderHiddenInput(),
          h('div', { className: 'ddi-body' }, renderBody()),
          h('div', { className: 'ddi-footer' }, renderFooter())
        )
      )

      var Portal = null
      if (typeof props.useDocumentPortal === 'function') {
        try { Portal = props.useDocumentPortal() } catch (error) { Portal = null }
      }
      if (Portal) return h(Portal, null, overlay)
      return overlay
    }

    // ---------------------------------------------------------------------
    // apply(ctx): locale + fallback style + settings row registration
    // ---------------------------------------------------------------------
    function apply(ctx) {
      if (!ctx || typeof ctx !== 'object') return

      if (typeof ctx.effect === 'function' && ctx.locale && typeof ctx.locale.register === 'function') {
        ctx.effect(function () {
          return ctx.locale.register(NS, { zh: zh, en: en })
        }, 'dsh-deepseek-import: locale dictionaries')
      }

      // The renderer installs meta().stylesheets on module materialization. If a
      // deployment ignores meta stylesheets, install the same CSS ourselves.
      if (typeof ctx.effect === 'function' && typeof document !== 'undefined' && document.head) {
        ctx.effect(function () {
          var fallback = null
          var timer = null
          function hasMetaStyle() {
            try { return !!document.querySelector('style[data-path="' + STYLESHEET_PATH + '"]') } catch (error) { return false }
          }
          function removeFallback() {
            if (fallback && fallback.parentNode) fallback.parentNode.removeChild(fallback)
            fallback = null
          }
          function installFallback() {
            if (fallback && fallback.parentNode) return
            if (hasMetaStyle()) return
            if (document.querySelector('style[data-dsh-deepseek-import="fallback"]')) return
            fallback = document.createElement('style')
            fallback.setAttribute('data-dsh-deepseek-import', 'fallback')
            fallback.textContent = CSS
            document.head.appendChild(fallback)
          }
          installFallback()
          timer = setTimeout(function () {
            timer = null
            if (hasMetaStyle()) { removeFallback(); return }
            installFallback()
          }, 250)
          return function () {
            if (timer) { clearTimeout(timer); timer = null }
            removeFallback()
          }
        }, 'dsh-deepseek-import: fallback styles')
      }

      var timers = new Set()
      function logWarn(message, error) {
        try { if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn('dsh-deepseek-import: ' + message, error) } catch (ignore) {}
      }
      function refreshNow() {
        try {
          var sessions = ctx.sessions
          if (!sessions || typeof sessions.refresh !== 'function') return Promise.resolve()
          return Promise.resolve(sessions.refresh()).catch(function (error) { logWarn('session list refresh failed', error) })
        } catch (error) {
          logWarn('session list refresh failed', error)
          return Promise.resolve()
        }
      }
      function refreshSoon(delay) {
        var ms = typeof delay === 'number' && isFinite(delay) ? delay : 700
        var timer = setTimeout(function () { timers.delete(timer); void refreshNow() }, ms)
        timers.add(timer)
      }
      if (typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () {
            for (var timer of timers) clearTimeout(timer)
            timers.clear()
          }
        }, 'dsh-deepseek-import: refresh timers')
      }

      function activeLocale() {
        try {
          var snapshot = ctx.locale && typeof ctx.locale.getSnapshot === 'function' ? ctx.locale.getSnapshot() : null
          return snapshot && snapshot.active ? String(snapshot.active) : undefined
        } catch (error) { return undefined }
      }
      function formatTime(value) {
        var date = toDateValue(value)
        if (!date) return ''
        try { return new Intl.DateTimeFormat(activeLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date) } catch (error) { return date.toLocaleString() }
      }
      function formatDate(value) {
        var date = toDateValue(value)
        if (!date) return ''
        try { return new Intl.DateTimeFormat(activeLocale(), { year: 'numeric', month: 'short', day: 'numeric' }).format(date) } catch (error) { return date.toLocaleDateString() }
      }

      var injected = {
        refreshSessions: refreshNow,
        refreshSoon: refreshSoon,
        formatTime: formatTime,
        formatDate: formatDate,
      }

      if (ctx.slots && typeof ctx.slots.inject === 'function' && typeof ctx.slots.register === 'function') {
        ctx.slots.inject(SLOT, function () {
          return ctx.slots.register({
            name: SLOT,
            id: ROW_ID,
            order: 92,
            locale: NS,
            inject: function () { return injected },
          }, ImportSessionsRow)
        })
      }
    }

    var inject = ['slots', 'locale', 'sessions']
    return { inject: inject, apply: apply }
  },
  meta: function () {
    return {
      stylesheets: {
        'dsh-deepseek-import.css': {
          text: function () { return DDI_CSS },
        },
      },
    }
  },
})
