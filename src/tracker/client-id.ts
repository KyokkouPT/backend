/**
 * BitTorrent 客户端识别。
 *
 * peer_id 是 20 字节，绝大多数客户端用 `-XXYYYY-` 开头：
 * `XX` 是客户端代码，`YYYY` 是版本数字。但这不是规范，各家实现差异很大，
 * 所以这里按「已知前缀表 + 兜底」处理，识别不出就返回 unknown，不猜测。
 *
 * 输入是原始字节的十六进制串（announce 里 peer_id 必须先按原始字节处理，
 * 不能先 UTF-8 解码 —— 见 docs/16 TRK-2）。
 */

export type ClientIdentity = {
  /** 展示名，如 `qBittorrent 4.6.2`；识别不出为 `Unknown`。 */
  name: string;
  /** 家族键，如 `qbittorrent`；用于统计聚合与黑白名单。 */
  family: string;
};

const UNKNOWN: ClientIdentity = { name: "Unknown", family: "unknown" };

/** `-XX` 前缀 → 家族。参考 BEP 20 与实际部署的常见实现。 */
const AZUREUS_STYLE: Record<string, string> = {
  AB: "artemis",
  AG: "argentum",
  AL: "allpeers",
  AT: "ares",
  AZ: "azureus",
  BB: "bitbuddy",
  BC: "bitcomet",
  BE: "baretorrent",
  BL: "bittorrent-shark",
  BS: "bittorrent",
  BT: "bittornado",
  BW: "bitwarrior",
  CD: "enhanced-ct",
  DE: "deluge",
  DP: "demonoid",
  FD: "frostwire",
  FW: "frostwire",
  HL: "halite",
  KG: "ktorrent",
  KT: "ktorrent",
  LW: "limewire",
  MO: "monotorrent",
  MP: "moo-police",
  MT: "mtorrent",
  PB: "phoenix",
  PD: "pando",
  PI: "pico",
  RF: "rasterbar",
  RT: "rtorrent",
  SB: "swiftbit",
  SD: "thunder",
  TR: "transmission",
  TX: "tixati",
  UT: "utorrent",
  UW: "utorrent-web",
  VS: "vuse",
  WW: "webwatcher",
  XL: "xunlei",
};

/** 展示名映射：家族键 → 友好名称。未列出的用家族键首字母大写。 */
const FAMILY_LABEL: Record<string, string> = {
  qbittorrent: "qBittorrent",
  transmission: "Transmission",
  deluge: "Deluge",
  utorrent: "uTorrent",
  bittorrent: "BitTorrent",
  bittornado: "BitTornado",
  rtorrent: "rTorrent",
  libtorrent: "libtorrent",
  ktorrent: "KTorrent",
  bitcomet: "BitComet",
  vuze: "Vuze",
  azureus: "Azureus",
  xunlei: "Xunlei",
  thunder: "Thunder",
  tixati: "Tixati",
  halite: "Halite",
  mtorrent: "M-Torrent",
  "bittorrent-shark": "BitTorrent Shark",
  unknown: "Unknown",
};

/** 把 `-qB4600-` 里的版本段解码成 `4.6.0` 之类的可读版本。 */
function decodeVersion(segment: string): string | null {
  if (segment.length < 2) return null;

  // 常见两种编码：
  // 1) 全数字：`4600` → 4.6.0.0（取前 3 段，去掉尾部 0）
  // 2) 字母+数字：`A0B1` 之类，按 base-36 逐位
  if (/^\d+$/.test(segment)) {
    const digits = [...segment].map(Number);
    const trimmed = digits.length > 3 ? digits.slice(0, 3) : digits;
    // 去掉末尾连续的 0，但至少保留一位
    while (trimmed.length > 1 && trimmed[trimmed.length - 1] === 0) trimmed.pop();
    return trimmed.join(".");
  }

  // 字母数字混合：每个字符是 base-36 的一位
  const values: number[] = [];
  for (const char of segment) {
    const code = char.charCodeAt(0);
    if (char >= "0" && char <= "9") values.push(code - 48);
    else if (char >= "A" && char <= "Z") values.push(code - 55);
    else if (char >= "a" && char <= "z") values.push(code - 87);
    else return null;
  }
  while (values.length > 1 && values[values.length - 1] === 0) values.pop();
  return values.join(".");
}

/**
 * 从 peer_id 十六进制串解析客户端。
 *
 * 只做前缀匹配，不做猜测：识别不出就返回 unknown。
 */
export function identifyClient(peerIdHex: string): ClientIdentity {
  const hex = peerIdHex.trim().toLowerCase();
  if (hex.length < 8) return UNKNOWN;

  // 把前 8 个字节转成 ASCII 用于匹配；非 ASCII 会被替换成占位符。
  const prefix = safeAscii(hex, 8);

  // qBittorrent：`-qB4600-`，注意 `q` 小写 `B` 大写。
  if (/^-qB[0-9A-Za-z]{4}-$/.test(prefix)) {
    const version = decodeVersion(prefix.slice(3, 7));
    return {
      name: version ? `qBittorrent ${version}` : "qBittorrent",
      family: "qbittorrent",
    };
  }

  // 标准 `-XXYYYY-` 形式
  const match = /^-([A-Za-z]{2})([0-9A-Za-z]{4})-$/.exec(prefix);
  if (match) {
    const code = match[1]!.toUpperCase();
    const family = AZUREUS_STYLE[code];
    if (family) {
      const version = decodeVersion(match[2]!);
      const label = FAMILY_LABEL[family] ?? family;
      return { name: version ? `${label} ${version}` : label, family };
    }
    return { name: `Client ${code}`, family: code.toLowerCase() };
  }

  // libtorrent 系（rtorrent / qbittorrent 旧版）有时用 `lt` 或 `LX` 前缀
  if (prefix.startsWith("lt")) return { name: "libtorrent", family: "libtorrent" };

  return UNKNOWN;
}

/** 取十六进制串前 n 个字节的 ASCII 表示；不可打印字符替换为 `?`。 */
function safeAscii(hex: string, bytes: number): string {
  let output = "";
  const limit = Math.min(bytes * 2, hex.length);
  for (let index = 0; index < limit; index += 2) {
    const byte = Number.parseInt(hex.slice(index, index + 2), 16);
    if (!Number.isFinite(byte)) return output;
    output += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : "?";
  }
  return output;
}

/** 供站务端下拉/统计使用的家族列表（只列已知家族）。 */
export const KNOWN_CLIENT_FAMILIES: { family: string; label: string }[] = Array.from(
  new Set(Object.values(AZUREUS_STYLE).concat(["qbittorrent", "libtorrent"])),
)
  .map((family) => ({ family, label: FAMILY_LABEL[family] ?? family }))
  .sort((a, b) => a.label.localeCompare(b.label));
