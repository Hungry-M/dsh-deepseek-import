/**
 * 官方 v3 导出 ZIP 的测试夹具（不依赖第三方库）。
 * 供 test-search-links / test-official-export / test-official-archive / test-attachments 等复用。
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 写一个普通 ZIP（stored / deflate）。
 * @param {Array<[string, string|Buffer, 'deflate'|'stored'?]>} entries
 * @returns {Buffer}
 */
export function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content, how = 'deflate'] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const method = how === 'stored' ? 0 : 8;
    const body = method === 0 ? data : zlib.deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    chunks.push(local, nameBuf, body);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

/**
 * 一条官方消息。
 * @param {number} id
 * @param {number|null} parent
 * @param {'USER'|'ASSISTANT'} role
 * @param {string} insertedAt
 * @param {Array} fragments
 * @param {string} [status]
 */
export function officialMessage(id, parent, role, insertedAt, fragments, status = 'FINISHED') {
  return { id, parent_id: parent, role, status, inserted_at: insertedAt, fragments };
}

/**
 * 一份官方会话文件。
 * @param {{id:string,title:string,messages:Array,current?:number|null}} options
 */
export function officialSession({ id, title, messages, current = null }) {
  return {
    id,
    title,
    inserted_at: '2025-02-01T00:00:00.000Z',
    current_message_id: current,
    messages,
  };
}

/**
 * 把会话写成一个官方 v3 ZIP，返回 zip 路径。
 * @param {string} dir
 * @param {{sessions: Array, index?: Array, zipName?: string, extraEntries?: Array, manifest?: object}} options
 * @returns {string}
 */
export function writeOfficialZip(dir, { sessions, index, zipName = 'deepseek_data-test.zip', extraEntries = [], manifest = { export_format_version: 3 } }) {
  const rows = index ?? sessions.map((s) => ({
    id: s.id,
    inserted_at: s.inserted_at ?? '2025-01-01T00:00:00.000Z',
    updated_at: s.updated_at ?? '2025-01-02T00:00:00.000Z',
  }));
  const entries = [
    ['manifest.json', JSON.stringify(manifest), 'stored'],
    ['chat_session_index.json', JSON.stringify(rows)],
  ];
  for (const session of sessions) entries.push([`chat_sessions/${session.id}.json`, JSON.stringify(session)]);
  for (const entry of extraEntries) entries.push(entry);
  const buffer = makeZip(entries);
  const zipPath = `${dir}/${zipName}`;
  fs.writeFileSync(zipPath, buffer);
  return { zipPath, buffer, entries };
}

/** 一个包含搜索 / 抓取 / 链接 / 跳过项的官方会话。 */
export function searchSession() {
  return officialSession({
    id: 'chat-search',
    title: '搜索与链接',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2025-01-01T00:00:01Z', [
        { type: 'REQUEST', content: '帮我查一下 DeepSeek Harness，并打开官网' },
      ]),
      officialMessage(2, 1, 'ASSISTANT', '2025-01-01T00:00:02Z', [
        { type: 'THINK', content: '先想想怎么搜', elapsed_secs: 2 },
        {
          type: 'TOOL_SEARCH',
          queries: ['deepseek harness', '   '],
          results: [
            { url: 'https://example.com/a', title: 'Example A', snippet: '摘要 A', published_at: '2026-01-01' },
            { url: 'https://example.org/b', title: null, snippet: null, published_at: null },
          ],
          status: 'FINISHED',
          stage_id: 1,
        },
        { type: 'TOOL_OPEN', status: 'FINISHED', url: 'https://example.com/a', title: '页面 A', stage_id: 1 },
        { type: 'RESPONSE', content: '第一段回答。' },
        {
          type: 'READ_LINK',
          results: [
            { url: 'https://example.com/x', title: '链接 X' },
            { url: 'https://example.com/y' },
            { url: null, title: '只有标题' },
            { url: null, title: null },
          ],
        },
        { type: 'TOOL_SEARCH', queries: ['失败查询'], results: [], status: 'FAILED', stage_id: 2 },
        { type: 'TOOL_OPEN', status: 'FAILED', url: 'https://fail.example', title: null, stage_id: 2 },
        { type: 'TOOL_SEARCH', queries: ['进行中'], results: [], status: 'WIP' },
        { type: 'TOOL_OPEN', status: 'WIP', url: 'https://wip.example', title: 'WIP' },
        { type: 'TOOL_SEARCH', queries: ['   '], results: [], status: 'FINISHED' },
        { type: 'TOOL_OPEN', status: 'FINISHED', url: null, title: '无地址' },
        { type: 'TOOL_IMAGE_SEARCH', status: 'FINISHED', results: [{}] },
        { type: 'TOOL_FIND', status: 'FINISHED', pattern: 'find-sentinel' },
        { type: 'PARTIAL_FILE_READ', ratio: 0.5 },
        { type: 'TIP', content: 'tip-sentinel' },
        { type: 'RESPONSE', content: '第二段回答。' },
      ]),
      // 不选中的旁支：current_message_id=2，这条不在当前链里
      officialMessage(3, 1, 'USER', '2025-01-01T00:00:03Z', [{ type: 'REQUEST', content: '旁支问题' }]),
    ],
  });
}

/** 一个只有工具调用、没有正文回答的会话（用于验证 step 仍会生成）。 */
export function toolOnlySession() {
  return officialSession({
    id: 'chat-tool-only',
    title: '只调用工具',
    current: 2,
    messages: [
      officialMessage(1, null, 'USER', '2025-01-02T00:00:01Z', [{ type: 'REQUEST', content: '只搜不答' }]),
      officialMessage(2, 1, 'ASSISTANT', '2025-01-02T00:00:02Z', [
        {
          type: 'TOOL_SEARCH',
          queries: ['only tool'],
          results: [{ url: 'https://example.net/doc', title: 'Doc', snippet: 'doc', published_at: null }],
          status: 'FINISHED',
        },
      ]),
    ],
  });
}
