import {
  MAX_MESSAGE_CHARS,
  MAX_REPLY_TEXT_CHARS,
  REACTION_IDS,
  type GameOutcome,
  type ReactionId,
  type ReplyPreview,
  type ReportReason,
  type RpsChoice,
  type TttCell,
  type TttMark,
} from "../shared/protocol";
import type { ConnectionStatus } from "./ws";

export type Locale = "id" | "en";
export type ChatPhase = "landing" | "idle" | "waiting" | "matched";
export type E2EEStatus = "hidden" | "handshaking" | "ready";
export type InfoTab = "rules" | "privacy" | "contact";

export interface TttViewState {
  board: readonly TttCell[];
  myMark: TttMark;
  turn: TttMark;
  winner: TttMark | "draw" | null;
  winLine: readonly [number, number, number] | null;
}

export interface RpsViewState {
  myChoice: RpsChoice | null;
  partnerCommitted: boolean;
  partnerChoice: RpsChoice | null;
  outcome: GameOutcome | null;
  invalidProof: boolean;
}

const REACTION_GLYPHS: Record<ReactionId, string> = {
  wave: "👋",
  laugh: "😂",
  love: "❤️",
  wow: "😮",
  fire: "🔥",
  clap: "👏",
  sad: "😢",
  party: "🎉",
};

const URL_PATTERN = /\b(?:https?:\/\/\S+|www\.\S+|(?:[a-z0-9-]+\.)+(?:com|net|org|id|co\.id|io|me|ly|gg|xyz|app|dev|link|site|online|info|biz|tv|cc|to|ru|cn|tk|ml|ga|cf)(?:\/\S*)?)/gi;

const PROFANITY_PATTERN =
  /\b(?:anjing|anjir|bangsat|bajingan|kontol|memek|ngentot|jancok|jancuk|asu|goblok|tolol|bego|pepek|perek|lonte|brengsek|kampret|keparat|bacot|taik|fuck(?:ing|ed|er)?|motherfucker|shit(?:ty)?|bitch|asshole|bastard|cunt|dick|pussy|whore|slut|nigger|faggot|retard)\b/gi;

const ISO_COUNTRY_PATTERN = /^[A-Z]{2}$/;
const UNKNOWN_COUNTRIES: ReadonlySet<string> = new Set(["XX", "T1"]);

export interface PartnerCountryDisplay {
  known: boolean;
  code: string | null;
  flag: string | null;
  name: string;
}

const SVG_NS = "http://www.w3.org/2000/svg";

type FlagBands = readonly [string, ...string[]];

const HORIZONTAL_FLAGS: Readonly<Record<string, FlagBands>> = {
  ID: ["#e11d48", "#ffffff"],
  MC: ["#e11d48", "#ffffff"],
  PL: ["#ffffff", "#e11d48"],
  UA: ["#2563eb", "#facc15"],
  DE: ["#111111", "#dc2626", "#facc15"],
  NL: ["#dc2626", "#ffffff", "#1d4ed8"],
  RU: ["#ffffff", "#2563eb", "#dc2626"],
  AT: ["#dc2626", "#ffffff", "#dc2626"],
  HU: ["#dc2626", "#ffffff", "#16a34a"],
  BG: ["#ffffff", "#16a34a", "#dc2626"],
  EE: ["#2563eb", "#111111", "#ffffff"],
  LT: ["#facc15", "#16a34a", "#dc2626"],
  ES: ["#dc2626", "#facc15", "#facc15", "#dc2626"],
  TH: ["#dc2626", "#ffffff", "#1e3a8a", "#1e3a8a", "#ffffff", "#dc2626"],
  AR: ["#60a5fa", "#ffffff", "#60a5fa"],
  CO: ["#facc15", "#facc15", "#1d4ed8", "#dc2626"],
  IN: ["#f97316", "#ffffff", "#16a34a"],
  EG: ["#dc2626", "#ffffff", "#111111"],
};

const VERTICAL_FLAGS: Readonly<Record<string, FlagBands>> = {
  FR: ["#1d4ed8", "#ffffff", "#dc2626"],
  IT: ["#16a34a", "#ffffff", "#dc2626"],
  BE: ["#111111", "#facc15", "#dc2626"],
  IE: ["#16a34a", "#ffffff", "#f97316"],
  NG: ["#16a34a", "#ffffff", "#16a34a"],
  PE: ["#dc2626", "#ffffff", "#dc2626"],
  RO: ["#1d4ed8", "#facc15", "#dc2626"],
  CA: ["#dc2626", "#ffffff", "#ffffff", "#dc2626"],
  MX: ["#16a34a", "#ffffff", "#dc2626"],
};

function createSvgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

export function createCountryFlagSvg(code: string): SVGSVGElement | null {
  const normalized = code.trim().toUpperCase();
  const hBands = HORIZONTAL_FLAGS[normalized];
  const vBands = VERTICAL_FLAGS[normalized];

  const buildBase = (): SVGSVGElement =>
    createSvgEl("svg", {
      viewBox: "0 0 24 16",
      width: "22",
      height: "15",
      class: "country-flag-svg",
      "aria-hidden": "true",
    }) as SVGSVGElement;

  if (hBands) {
    const svg = buildBase();
    const h = 16 / hBands.length;
    hBands.forEach((fill, idx) => {
      svg.appendChild(
        createSvgEl("rect", {
          x: "0",
          y: String(idx * h),
          width: "24",
          height: String(h + 0.1),
          fill,
        }),
      );
    });
    return svg;
  }

  if (vBands) {
    const svg = buildBase();
    const w = 24 / vBands.length;
    vBands.forEach((fill, idx) => {
      svg.appendChild(
        createSvgEl("rect", {
          x: String(idx * w),
          y: "0",
          width: String(w + 0.1),
          height: "16",
          fill,
        }),
      );
    });
    return svg;
  }

  if (normalized === "JP") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "12", cy: "8", r: "4.4", fill: "#dc2626" }));
    return svg;
  }

  if (normalized === "BD") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#15803d" }));
    svg.appendChild(createSvgEl("circle", { cx: "11", cy: "8", r: "4.4", fill: "#dc2626" }));
    return svg;
  }

  if (normalized === "SG") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "8", fill: "#e11d48" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "8", width: "24", height: "8", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "5.2", cy: "4", r: "2.4", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "6.2", cy: "4", r: "2.1", fill: "#e11d48" }));
    return svg;
  }

  if (normalized === "VN") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#dc2626" }));
    svg.appendChild(
      createSvgEl("polygon", {
        points: "12,3.5 13.3,7.3 17.3,7.3 14,9.6 15.2,13.3 12,11 8.8,13.3 10,9.6 6.7,7.3 10.7,7.3",
        fill: "#facc15",
      }),
    );
    return svg;
  }

  if (normalized === "US" || normalized === "MY") {
    const svg = buildBase();
    for (let i = 0; i < 7; i++) {
      svg.appendChild(
        createSvgEl("rect", {
          x: "0",
          y: String((i * 16) / 7),
          width: "24",
          height: String(16 / 7 + 0.1),
          fill: i % 2 === 0 ? "#dc2626" : "#ffffff",
        }),
      );
    }
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "11", height: "9", fill: "#1e3a8a" }));
    if (normalized === "MY") {
      svg.appendChild(createSvgEl("circle", { cx: "5.2", cy: "4.5", r: "2.3", fill: "#facc15" }));
      svg.appendChild(createSvgEl("circle", { cx: "6.1", cy: "4.5", r: "1.9", fill: "#1e3a8a" }));
    }
    return svg;
  }

  if (normalized === "GB") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#1e3a8a" }));
    svg.appendChild(createSvgEl("rect", { x: "9.5", y: "0", width: "5", height: "16", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "5.5", width: "24", height: "5", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("rect", { x: "10.5", y: "0", width: "3", height: "16", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "6.5", width: "24", height: "3", fill: "#dc2626" }));
    return svg;
  }

  if (normalized === "KR") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "12", cy: "8", r: "4", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("path", { d: "M8 8 A4 4 0 0 0 16 8 Z", fill: "#1d4ed8" }));
    return svg;
  }

  if (normalized === "BR") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#16a34a" }));
    svg.appendChild(createSvgEl("polygon", { points: "12,2 22,8 12,14 2,8", fill: "#facc15" }));
    svg.appendChild(createSvgEl("circle", { cx: "12", cy: "8", r: "3.2", fill: "#1d4ed8" }));
    return svg;
  }

  if (normalized === "PH") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "8", fill: "#1d4ed8" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "8", width: "24", height: "8", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("polygon", { points: "0,0 10,8 0,16", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "3.5", cy: "8", r: "1.8", fill: "#facc15" }));
    return svg;
  }

  if (normalized === "CN") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("circle", { cx: "5.5", cy: "5", r: "2.2", fill: "#facc15" }));
    return svg;
  }

  if (normalized === "CH") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("rect", { x: "10", y: "3", width: "4", height: "10", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("rect", { x: "7", y: "6", width: "10", height: "4", fill: "#ffffff" }));
    return svg;
  }

  if (normalized === "SE") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#1d4ed8" }));
    svg.appendChild(createSvgEl("rect", { x: "7", y: "0", width: "3", height: "16", fill: "#facc15" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "6.5", width: "24", height: "3", fill: "#facc15" }));
    return svg;
  }

  if (normalized === "TR") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("circle", { cx: "9.5", cy: "8", r: "3.6", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("circle", { cx: "10.8", cy: "8", r: "2.9", fill: "#dc2626" }));
    return svg;
  }

  if (normalized === "AU") {
    const svg = buildBase();
    svg.appendChild(createSvgEl("rect", { x: "0", y: "0", width: "24", height: "16", fill: "#1e3a8a" }));
    svg.appendChild(createSvgEl("rect", { x: "4", y: "0", width: "2.5", height: "8", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "2.8", width: "11", height: "2.5", fill: "#ffffff" }));
    svg.appendChild(createSvgEl("rect", { x: "4.6", y: "0", width: "1.3", height: "8", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("rect", { x: "0", y: "3.4", width: "11", height: "1.3", fill: "#dc2626" }));
    svg.appendChild(createSvgEl("circle", { cx: "18", cy: "11", r: "1.5", fill: "#ffffff" }));
    return svg;
  }

  return null;
}

export function countryCodeToFlag(code: string | null): string | null {
  if (!code) {
    return null;
  }
  const normalized = code.trim().toUpperCase();
  if (!ISO_COUNTRY_PATTERN.test(normalized) || UNKNOWN_COUNTRIES.has(normalized)) {
    return null;
  }
  const first = 0x1f1e6 + (normalized.charCodeAt(0) - 65);
  const second = 0x1f1e6 + (normalized.charCodeAt(1) - 65);
  return String.fromCodePoint(first, second);
}

export function formatPartnerCountry(code: string | null, locale: Locale = "id"): PartnerCountryDisplay {
  const flag = countryCodeToFlag(code);
  if (!flag || !code) {
    return {
      known: false,
      code: null,
      flag: null,
      name: locale === "id" ? "Lokasi tidak diketahui" : "Unknown location",
    };
  }
  const normalized = code.trim().toUpperCase();
  let name = normalized;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function") {
      const displayNames = new Intl.DisplayNames([locale], { type: "region" });
      const resolved = displayNames.of(normalized);
      if (resolved && resolved.length > 0) {
        name = resolved;
      }
    }
  } catch {
    name = normalized;
  }
  return { known: true, code: normalized, flag, name };
}

export function filterIncomingText(text: string, locale: Locale = "id"): string {
  const linkPlaceholder = locale === "id" ? "[link disembunyikan]" : "[link removed]";
  const withoutLinks = text.replace(URL_PATTERN, linkPlaceholder);
  return withoutLinks.replace(PROFANITY_PATTERN, (match) => "*".repeat(match.length));
}

interface Strings {
  appName: string;
  pageTitle: string;
  infoBtn: string;
  langSwitchLabel: string;
  landingTitle: string;
  landingSubtitle: string;
  rulesHeading: string;
  rules: readonly string[];
  agreeRules: string;
  agreeAge: string;
  startBtn: string;
  linkRules: string;
  linkPrivacy: string;
  linkContact: string;
  statusConnected: string;
  statusConnecting: string;
  statusReconnecting: string;
  statusDisconnected: string;
  e2eeHandshaking: string;
  e2eeReady: string;
  onlineLabel: string;
  filterBadge: string;
  blockBtn: string;
  reportBtn: string;
  skipBtn: string;
  findAgainBtn: string;
  waitingBtn: string;
  sendBtn: string;
  inputPlaceholderReady: string;
  inputPlaceholderWaitKey: string;
  inputPlaceholderIdle: string;
  typingText: string;
  typingShort: string;
  reportTitle: string;
  reportDesc: string;
  reportReasonLabel: string;
  reasons: Record<ReportReason, string>;
  reportEvidenceLabel: string;
  reportEvidenceNote: string;
  reportCancel: string;
  reportSubmit: string;
  sysSearching: string;
  sysMatched: string;
  sysEncrypted: string;
  sysPartnerLeft: string;
  sysSkipped: string;
  sysBlocked: string;
  sysReported: string;
  sysRateLimit: string;
  sysBanned: string;
  sysDisconnected: string;
  sysReconnected: string;
  sysDecryptError: string;
  sysKeyError: string;
  sysServerError: string;
  infoRulesTitle: string;
  infoRulesItems: readonly string[];
  infoRulesEnforcement: string;
  infoPrivacyTitle: string;
  infoPrivacyItems: readonly string[];
  infoPrivacyMitmWarning: string;
  infoContactTitle: string;
  infoContactBody: string;
  infoContactUnderage: string;
  infoContactAppeal: string;
  reactions: Record<ReactionId, string>;
  gameTttName: string;
  gameRpsName: string;
  gameYourTurn: string;
  gamePartnerTurn: string;
  gameYouWin: string;
  gamePartnerWin: string;
  gameDraw: string;
  gameReplay: string;
  rpsPickPrompt: string;
  rpsWaitingPartner: string;
  rpsPartnerReady: string;
  rpsInvalidProof: string;
  rpsChoices: Record<RpsChoice, string>;
  rpsYouLabel: string;
  rpsPartnerLabel: string;
  replyToMe: string;
  replyToPartner: string;
  replyBtnTitle: string;
}

const DICT: Record<Locale, Strings> = {
  id: {
    appName: "Let's Be Friends",
    pageTitle: "Let's Be Friends - Make a connection",
    infoBtn: "Aturan, Privasi & Aduan",
    langSwitchLabel: "Bahasa: ID → English",
    landingTitle: "Obrolan teks anonim 1 lawan 1",
    landingSubtitle: "Terhubung dengan orang acak tanpa akun. Pesan dienkripsi end-to-end di perangkatmu dan tidak pernah disimpan.",
    rulesHeading: "Aturan Singkat",
    rules: [
      "Bersikap sopan — dilarang pelecehan, ujaran kebencian, atau konten seksual tidak pantas.",
      "Layanan ini hanya untuk pengguna berusia 18 tahun ke atas.",
      "Jangan bagikan data pribadi (nomor HP, alamat, atau akun media sosial).",
      "Tekan Skip atau tombol Esc kapan saja untuk mencari lawan bicara baru.",
    ],
    agreeRules: "Saya telah membaca dan menyetujui aturan komunitas.",
    agreeAge: "Saya mengonfirmasi bahwa saya berusia 18 tahun atau lebih.",
    startBtn: "Mulai Chat",
    linkRules: "Aturan",
    linkPrivacy: "Privasi",
    linkContact: "Kontak Aduan",
    statusConnected: "Terhubung",
    statusConnecting: "Menghubungkan...",
    statusReconnecting: "Menyambung ulang...",
    statusDisconnected: "Terputus",
    e2eeHandshaking: "Menyiapkan E2EE...",
    e2eeReady: "E2EE Aktif",
    onlineLabel: "online",
    filterBadge: "Filter link & kata kasar aktif",
    blockBtn: "Blokir",
    reportBtn: "Laporkan",
    skipBtn: "Skip",
    findAgainBtn: "Cari lagi",
    waitingBtn: "Mencari...",
    sendBtn: "Kirim",
    inputPlaceholderReady: "Tulis pesan...",
    inputPlaceholderWaitKey: "Menyiapkan enkripsi...",
    inputPlaceholderIdle: "Tekan Cari lagi untuk mulai...",
    typingText: "Lawan bicara sedang mengetik...",
    typingShort: "mengetik...",
    reportTitle: "Laporkan Pengguna",
    reportDesc: "Melaporkan akan segera memutus obrolan ini dan mencegah dipasangkan kembali selama sesi.",
    reportReasonLabel: "Alasan laporan",
    reasons: {
      harassment: "Pelecehan atau ujaran kebencian",
      sexual: "Konten seksual tidak pantas",
      underage: "Dugaan anak di bawah umur (<18)",
      spam: "Spam atau penipuan",
      other: "Pelanggaran lainnya",
    },
    reportEvidenceLabel: "Sertakan hingga 20 pesan terakhir sebagai bukti",
    reportEvidenceNote: "Opsional. Jika tidak dicentang, tidak ada isi pesan yang dikirim ke server. Bukti dihapus otomatis setelah 30 hari.",
    reportCancel: "Batal",
    reportSubmit: "Kirim Laporan",
    sysSearching: "Mencari lawan bicara...",
    sysMatched: "Terhubung dengan lawan bicara baru. Menyiapkan enkripsi...",
    sysEncrypted: "Enkripsi end-to-end aktif. Kamu sudah bisa mulai mengobrol.",
    sysPartnerLeft: "Lawan bicara meninggalkan obrolan. Tekan Cari lagi untuk obrolan baru.",
    sysSkipped: "Kamu melewati obrolan ini. Mencari lawan bicara baru...",
    sysBlocked: "Pengguna diblokir untuk sesi ini. Tekan Cari lagi untuk obrolan baru.",
    sysReported: "Laporan terkirim dan obrolan diakhiri. Terima kasih telah menjaga keamanan komunitas.",
    sysRateLimit: "Terlalu cepat. Tunggu sebentar sebelum mengirim pesan atau skip lagi.",
    sysBanned: "Aksesmu dibatasi sementara karena pelanggaran aturan komunitas.",
    sysDisconnected: "Koneksi terputus. Mencoba menghubungkan ulang...",
    sysReconnected: "Koneksi pulih. Tekan Cari lagi untuk mencari lawan bicara.",
    sysDecryptError: "Sebuah pesan gagal didekripsi.",
    sysKeyError: "Gagal menyiapkan kunci enkripsi. Coba skip untuk pasangan baru.",
    sysServerError: "Permintaan ditolak server. Silakan coba lagi.",
    infoRulesTitle: "Aturan Komunitas",
    infoRulesItems: [
      "Pengguna wajib berusia 18 tahun atau lebih.",
      "Dilarang keras melakukan pelecehan, ancaman, ujaran kebencian, atau diskriminasi.",
      "Dilarang mengirim konten seksual tidak diminta, eksploitasi anak, atau materi ilegal.",
      "Dilarang mengirim spam, tautan phishing, atau menyebarkan data pribadi orang lain (doxxing).",
      "Gunakan tombol Blokir atau Laporkan bila menemui pelanggaran.",
    ],
    infoRulesEnforcement: "Penegakan otomatis: 3 laporan dari pelapor berbeda dalam 24 jam akan memicu blokir otomatis 24 jam. Pelanggaran berulang akan dikenai blokir 7 hari.",
    infoPrivacyTitle: "Privasi & Batasan Keamanan",
    infoPrivacyItems: [
      "Tanpa akun dan tanpa riwayat chat: pesan dienkripsi end-to-end di browser menggunakan ECDH P-256, HKDF-SHA-256, dan AES-GCM 256-bit.",
      "Pesan tidak disimpan di server, kecuali hingga 20 pesan terakhir yang secara sukarela Anda sertakan saat mengirim laporan.",
      "Alamat IP hanya disimpan dalam bentuk hash HMAC-SHA-256 untuk pencegahan spam/ban dan tidak pernah dicatat secara mentah.",
      "Data laporan dihapus otomatis oleh sistem setelah 30 hari.",
    ],
    infoPrivacyMitmWarning: "Keterbatasan E2EE: server yang berniat buruk atau diretas bisa menukar public key (man-in-the-middle), metadata (IP, negara, waktu, ukuran) tetap terlihat server, dan lawan bicara bisa menyalin chat.",
    infoContactTitle: "Kontak Aduan & Banding",
    infoContactBody: "Untuk aduan darurat, laporan penyalahgunaan, permintaan penghapusan data, atau banding blokir, hubungi pengelola melalui email:",
    infoContactUnderage: "Prioritas utama: laporan dugaan anak di bawah umur (<18) atau eksploitasi diprioritaskan untuk ditindaklanjuti segera.",
    infoContactAppeal: "Catatan banding ban: sertakan perkiraan waktu kejadian dan alasan. Ban berbasis hash IP dapat memengaruhi pengguna lain di jaringan/Wi-Fi bersama.",
    reactions: {
      wave: "Halo!",
      laugh: "Ngakak",
      love: "Suka",
      wow: "Kaget",
      fire: "Keren!",
      clap: "Mantap",
      sad: "Sedih",
      party: "Seru!",
    },
    gameTttName: "Tic-Tac-Toe",
    gameRpsName: "Batu-Gunting-Kertas",
    gameYourTurn: "Giliranmu",
    gamePartnerTurn: "Giliran lawan...",
    gameYouWin: "Kamu menang!",
    gamePartnerWin: "Lawan menang!",
    gameDraw: "Seri!",
    gameReplay: "Main lagi",
    rpsPickPrompt: "Pilih jurusmu:",
    rpsWaitingPartner: "Pilihan terkunci — menunggu lawan...",
    rpsPartnerReady: "Lawan sudah memilih! Giliranmu:",
    rpsInvalidProof: "Bukti pilihan lawan tidak valid.",
    rpsChoices: {
      rock: "✊ Batu",
      paper: "✋ Kertas",
      scissors: "✌️ Gunting",
    },
    rpsYouLabel: "Kamu",
    rpsPartnerLabel: "Lawan",
    replyToMe: "Membalas Kamu",
    replyToPartner: "Membalas Lawan",
    replyBtnTitle: "Balas pesan",
  },
  en: {
    appName: "Let's Be Friends",
    pageTitle: "Let's Be Friends - Make a connection",
    infoBtn: "Rules, Privacy & Contact",
    langSwitchLabel: "Language: EN → Indonesia",
    landingTitle: "Anonymous 1-on-1 text chat",
    landingSubtitle: "Meet someone random without an account. Messages are end-to-end encrypted on your device and never stored.",
    rulesHeading: "Quick Rules",
    rules: [
      "Be respectful, no harassment, hate speech, or unwanted sexual content.",
      "You must be 18 years or older to use this service.",
      "Do not share personal details (phone numbers, addresses, or social accounts).",
      "Press Skip or the Esc key anytime to move on to someone new.",
    ],
    agreeRules: "I have read and agree to the community rules.",
    agreeAge: "I confirm that I am 18 years or older.",
    startBtn: "Start Chat",
    linkRules: "Rules",
    linkPrivacy: "Privacy",
    linkContact: "Abuse Contact",
    statusConnected: "Connected",
    statusConnecting: "Connecting...",
    statusReconnecting: "Reconnecting...",
    statusDisconnected: "Disconnected",
    e2eeHandshaking: "Setting up E2EE...",
    e2eeReady: "Secure",
    onlineLabel: "online",
    filterBadge: "Link & profanity filter on",
    blockBtn: "Block",
    reportBtn: "Report",
    skipBtn: "Skip",
    findAgainBtn: "Find again",
    waitingBtn: "Searching...",
    sendBtn: "Send",
    inputPlaceholderReady: "Type a message...",
    inputPlaceholderWaitKey: "Setting up encryption...",
    inputPlaceholderIdle: "Press Find again to start...",
    typingText: "Stranger is typing...",
    typingShort: "typing...",
    reportTitle: "Report User",
    reportDesc: "Reporting immediately ends this chat and prevents re-matching during your session.",
    reportReasonLabel: "Reason",
    reasons: {
      harassment: "Harassment or hate speech",
      sexual: "Unwanted sexual content",
      underage: "Suspected underage user (<18)",
      spam: "Spam or scam",
      other: "Other violation",
    },
    reportEvidenceLabel: "Include up to the last 20 messages as evidence",
    reportEvidenceNote: "Optional. If unchecked, no message content is sent to the server. Reports are auto-deleted after 30 days.",
    reportCancel: "Cancel",
    reportSubmit: "Submit Report",
    sysSearching: "Looking for someone to chat with...",
    sysMatched: "Connected to a stranger. Setting up encryption...",
    sysEncrypted: "End-to-end encryption is active. Say hello!",
    sysPartnerLeft: "Stranger has left the chat. Press Find again to start a new chat.",
    sysSkipped: "You skipped this chat. Looking for someone new...",
    sysBlocked: "User blocked for this session. Press Find again to start a new chat.",
    sysReported: "Report submitted and chat ended. Thank you for keeping the community safe.",
    sysRateLimit: "You are going too fast. Please wait a moment before sending or skipping.",
    sysBanned: "Your access has been temporarily suspended due to rule violations.",
    sysDisconnected: "Connection lost. Attempting to reconnect...",
    sysReconnected: "Reconnected. Press Find again to find a partner.",
    sysDecryptError: "A message could not be decrypted.",
    sysKeyError: "Encryption handshake failed. Try skipping to a new partner.",
    sysServerError: "Server rejected the request. Please try again.",
    infoRulesTitle: "Community Rules",
    infoRulesItems: [
      "You must be at least 18 years old to use this service.",
      "Harassment, threats, hate speech, and discrimination are strictly prohibited.",
      "Do not send unsolicited sexual content, child exploitation material, or illegal content.",
      "No spam, phishing links, or sharing others' personal data (doxxing).",
      "Use the Block or Report buttons whenever someone breaks the rules.",
    ],
    infoRulesEnforcement: "Automated enforcement: 3 unique reporters within 24 hours triggers a 24-hour ban. Repeat offenses result in a 7-day ban.",
    infoPrivacyTitle: "Privacy & Security Limitations",
    infoPrivacyItems: [
      "No accounts and no chat history: messages are end-to-end encrypted in your browser with ECDH P-256, HKDF-SHA-256, and AES-GCM 256-bit.",
      "Messages are never stored on the server unless you explicitly attach up to 20 messages as evidence in a report.",
      "IP addresses are stored strictly as HMAC-SHA-256 hashes for abuse/ban prevention and are never logged in raw form.",
      "Submitted reports are automatically deleted after 30 days.",
    ],
    infoPrivacyMitmWarning:
      "E2EE limitations: a malicious or compromised server could swap public keys (man-in-the-middle), metadata (IP, country, timestamps, packet size) remains visible to the server, and your chat partner can still copy or screenshot the chat.",
    infoContactTitle: "Abuse Contact & Appeals",
    infoContactBody: "For urgent safety reports, abuse inquiries, takedown requests, or ban appeals, contact the operator at:",
    infoContactUnderage: "Top priority: reports involving suspected underage users (<18) or exploitation are prioritized for immediate review.",
    infoContactAppeal: "Ban appeal note: include approximate time and context. Hash-based IP bans may affect other users sharing the same network or Wi-Fi.",
    reactions: {
      wave: "Hey!",
      laugh: "LOL",
      love: "Love",
      wow: "Wow",
      fire: "Fire!",
      clap: "Bravo",
      sad: "Sad",
      party: "Party!",
    },
    gameTttName: "Tic-Tac-Toe",
    gameRpsName: "Rock-Paper-Scissors",
    gameYourTurn: "Your turn",
    gamePartnerTurn: "Stranger's turn...",
    gameYouWin: "You win!",
    gamePartnerWin: "Stranger wins!",
    gameDraw: "It's a draw!",
    gameReplay: "Play again",
    rpsPickPrompt: "Pick your move:",
    rpsWaitingPartner: "Locked in — waiting for stranger...",
    rpsPartnerReady: "Stranger locked in! Your pick:",
    rpsInvalidProof: "Partner reveal verification failed.",
    rpsChoices: {
      rock: "✊ Rock",
      paper: "✋ Paper",
      scissors: "✌️ Scissors",
    },
    rpsYouLabel: "You",
    rpsPartnerLabel: "Stranger",
    replyToMe: "Replying to You",
    replyToPartner: "Replying to Stranger",
    replyBtnTitle: "Reply",
  },
};

export type SystemMsgKey =
  | "sysSearching"
  | "sysMatched"
  | "sysEncrypted"
  | "sysPartnerLeft"
  | "sysSkipped"
  | "sysBlocked"
  | "sysReported"
  | "sysRateLimit"
  | "sysBanned"
  | "sysDisconnected"
  | "sysReconnected"
  | "sysDecryptError"
  | "sysKeyError"
  | "sysServerError";

export interface ChatUICallbacks {
  onStart: () => void;
  onAction: () => void;
  onSend: (text: string) => void;
  onInputChange: (value: string) => void;
  onEscapeKey: () => void;
  onBlock: () => void;
  onReportSubmit: (reason: ReportReason, includeEvidence: boolean) => void;
  onSendReaction: (id: ReactionId, alt: string) => void;
  onStartGame: (game: "ttt" | "rps") => void;
  onTttCellClick: (cell: number) => void;
  onRpsPick: (choice: RpsChoice) => void;
  onReplayGame: () => void;
  onCloseGame: () => void;
  onReplySelect: (reply: ReplyPreview) => void;
  onReplyCancel: () => void;
}

const LANG_STORAGE_KEY = "chat-acak-lang";

function getEl<T>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as unknown as T;
}

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "id" || saved === "en") {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return navigator.language.toLowerCase().startsWith("en") ? "en" : "id";
}

export class ChatUI {
  private locale: Locale;
  private phase: ChatPhase = "landing";
  private connStatus: ConnectionStatus = "disconnected";
  private e2eeStatus: E2EEStatus = "hidden";
  private inputReady = false;
  private activeInfoTab: InfoTab = "rules";
  private contactEmail = "hananfijananto@gmail.com";
  private turnstileRequired = false;
  private turnstileReady = false;
  private partnerCountryCode: string | null = null;
  private onlineCount: number | null = null;

  private readonly appEl = getEl<HTMLDivElement>("app");
  private readonly menuBtn = getEl<HTMLButtonElement>("menu-btn");
  private readonly navDrawer = getEl<HTMLDivElement>("nav-drawer");
  private readonly drawerStatusGroup = getEl<HTMLDivElement>("drawer-status-group");
  private readonly langToggle = getEl<HTMLButtonElement>("lang-toggle");
  private readonly infoBtn = getEl<HTMLButtonElement>("info-btn");
  private readonly onlinePill = getEl<HTMLDivElement>("online-pill");
  private readonly onlineText = getEl<HTMLSpanElement>("online-text");
  private readonly statusPill = getEl<HTMLDivElement>("status-pill");
  private readonly statusDot = getEl<HTMLSpanElement>("status-dot");
  private readonly statusText = getEl<HTMLSpanElement>("status-text");
  private readonly e2eePill = getEl<HTMLDivElement>("e2ee-pill");
  private readonly e2eeText = getEl<HTMLSpanElement>("e2ee-text");

  private readonly landingScreen = getEl<HTMLElement>("landing-screen");
  private readonly landingTitle = getEl<HTMLHeadingElement>("landing-title");
  private readonly landingSubtitle = getEl<HTMLParagraphElement>("landing-subtitle");
  private readonly rulesHeading = getEl<HTMLHeadingElement>("rules-heading");
  private readonly rulesList = getEl<HTMLUListElement>("rules-list");
  private readonly agreeRules = getEl<HTMLInputElement>("agree-rules");
  private readonly agreeRulesLabel = getEl<HTMLSpanElement>("agree-rules-label");
  private readonly agreeAge = getEl<HTMLInputElement>("agree-age");
  private readonly agreeAgeLabel = getEl<HTMLSpanElement>("agree-age-label");
  private readonly turnstileBox = getEl<HTMLDivElement>("turnstile-box");
  private readonly hpField = getEl<HTMLInputElement>("hp-field");
  private readonly startBtn = getEl<HTMLButtonElement>("start-btn");
  private readonly linkRules = getEl<HTMLAnchorElement>("link-rules");
  private readonly linkPrivacy = getEl<HTMLAnchorElement>("link-privacy");
  private readonly linkContact = getEl<HTMLAnchorElement>("link-contact");

  private readonly chatScreen = getEl<HTMLElement>("chat-screen");
  private readonly chatToolbar = getEl<HTMLDivElement>("chat-toolbar");
  private readonly partnerCountryEl = getEl<HTMLDivElement>("partner-country");
  private readonly countryFlag = getEl<HTMLSpanElement>("country-flag");
  private readonly countryGlobe = getEl<SVGSVGElement>("country-globe");
  private readonly countryName = getEl<HTMLSpanElement>("country-name");
  private readonly blockBtn = getEl<HTMLButtonElement>("block-btn");
  private readonly reportBtn = getEl<HTMLButtonElement>("report-btn");
  private readonly messagesEl = getEl<HTMLDivElement>("messages");
  private readonly partnerTypingPill = getEl<HTMLDivElement>("partner-typing-pill");
  private readonly partnerTypingShort = getEl<HTMLSpanElement>("partner-typing-short");
  private readonly typingBar = getEl<HTMLDivElement>("typing-bar");
  private readonly typingText = getEl<HTMLSpanElement>("typing-text");
  private readonly replyBar = getEl<HTMLDivElement>("reply-bar");
  private readonly replyBarWho = getEl<HTMLElement>("reply-bar-who");
  private readonly replyBarText = getEl<HTMLSpanElement>("reply-bar-text");
  private readonly replyCancelBtn = getEl<HTMLButtonElement>("reply-cancel");
  private readonly composer = getEl<HTMLFormElement>("composer");
  private readonly actionBtn = getEl<HTMLButtonElement>("action-btn");
  private readonly gifBtn = getEl<HTMLButtonElement>("gif-btn");
  private readonly gameBtn = getEl<HTMLButtonElement>("game-btn");
  private readonly gifTray = getEl<HTMLDivElement>("gif-tray");
  private readonly gameMenu = getEl<HTMLDivElement>("game-menu");
  private readonly startTttBtn = getEl<HTMLButtonElement>("start-ttt-btn");
  private readonly startRpsBtn = getEl<HTMLButtonElement>("start-rps-btn");
  private readonly gamePanel = getEl<HTMLElement>("game-panel");
  private readonly gameTitle = getEl<HTMLElement>("game-title");
  private readonly gameStatus = getEl<HTMLSpanElement>("game-status");
  private readonly gameReplay = getEl<HTMLButtonElement>("game-replay");
  private readonly gameClose = getEl<HTMLButtonElement>("game-close");
  private readonly gameBody = getEl<HTMLDivElement>("game-body");
  private readonly messageInput = getEl<HTMLInputElement>("message-input");

  private lastTttView: TttViewState | null = null;
  private lastRpsView: RpsViewState | null = null;
  private activeReply: ReplyPreview | null = null;
  private readonly charCount = getEl<HTMLSpanElement>("char-count");
  private readonly sendBtn = getEl<HTMLButtonElement>("send-btn");

  private readonly reportDialog = getEl<HTMLDialogElement>("report-dialog");
  private readonly reportForm = getEl<HTMLFormElement>("report-form");
  private readonly reportTitle = getEl<HTMLHeadingElement>("report-title");
  private readonly reportClose = getEl<HTMLButtonElement>("report-close");
  private readonly reportDesc = getEl<HTMLParagraphElement>("report-desc");
  private readonly reportReasonLabel = getEl<HTMLLabelElement>("report-reason-label");
  private readonly reportReason = getEl<HTMLSelectElement>("report-reason");
  private readonly optHarassment = getEl<HTMLOptionElement>("opt-harassment");
  private readonly optSexual = getEl<HTMLOptionElement>("opt-sexual");
  private readonly optUnderage = getEl<HTMLOptionElement>("opt-underage");
  private readonly optSpam = getEl<HTMLOptionElement>("opt-spam");
  private readonly optOther = getEl<HTMLOptionElement>("opt-other");
  private readonly reportIncludeEvidence = getEl<HTMLInputElement>("report-include-evidence");
  private readonly reportEvidenceLabel = getEl<HTMLElement>("report-evidence-label");
  private readonly reportEvidenceNote = getEl<HTMLElement>("report-evidence-note");
  private readonly reportCancel = getEl<HTMLButtonElement>("report-cancel");
  private readonly reportSubmit = getEl<HTMLButtonElement>("report-submit");

  private readonly infoDialog = getEl<HTMLDialogElement>("info-dialog");
  private readonly tabRules = getEl<HTMLButtonElement>("tab-rules");
  private readonly tabPrivacy = getEl<HTMLButtonElement>("tab-privacy");
  private readonly tabContact = getEl<HTMLButtonElement>("tab-contact");
  private readonly infoClose = getEl<HTMLButtonElement>("info-close");
  private readonly infoBody = getEl<HTMLDivElement>("info-body");

  private readonly callbacks: ChatUICallbacks;

  constructor(callbacks: ChatUICallbacks) {
    this.callbacks = callbacks;
    this.locale = detectInitialLocale();
    this.bindEvents();
    this.setupViewportSync();
    this.renderLocale();
    this.updateStartButtonState();
    this.updateControls();
    this.syncHashRoute();
  }

  private setupViewportSync(): void {
    const vv = window.visualViewport;
    if (!vv) {
      return;
    }

    const sync = (): void => {
      const height = Math.round(vv.height);
      const offsetTop = Math.max(0, Math.round(vv.offsetTop));
      document.documentElement.style.setProperty("--app-height", `${height}px`);
      document.documentElement.style.setProperty("--app-offset-top", `${offsetTop}px`);

      const keyboardOpen = window.innerHeight - vv.height > 120;
      this.appEl.classList.toggle("keyboard-open", keyboardOpen);

      if (keyboardOpen) {
        if (window.scrollY > 0) {
          window.scrollTo(0, 0);
        }
        this.scrollToBottom();
      }
    };

    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    window.addEventListener("orientationchange", () => {
      window.setTimeout(sync, 150);
    });
    sync();
  }

  private setMenuOpen(open: boolean): void {
    this.navDrawer.classList.toggle("hidden", !open);
    this.menuBtn.setAttribute("aria-expanded", String(open));
  }

  getLocale(): Locale {
    return this.locale;
  }

  getTurnstileContainer(): HTMLDivElement {
    return this.turnstileBox;
  }

  isHoneypotFilled(): boolean {
    return this.hpField.value.trim().length > 0;
  }

  setReplyTarget(reply: ReplyPreview | null): void {
    this.activeReply = reply;
    this.replyBar.classList.toggle("hidden", reply === null);
    if (!reply) {
      this.replyBarWho.textContent = "";
      this.replyBarText.textContent = "";
      return;
    }
    const t = DICT[this.locale];
    this.replyBarWho.textContent = reply.from === "me" ? t.replyToMe : t.replyToPartner;
    this.replyBarText.textContent = reply.text;
    this.messageInput.focus();
  }

  setTurnstileState(required: boolean, ready: boolean): void {
    this.turnstileRequired = required;
    this.turnstileReady = ready;
    this.turnstileBox.classList.toggle("hidden", !required);
    this.updateStartButtonState();
  }

  setContactEmail(email: string): void {
    this.contactEmail = email;
    if (this.infoDialog.open && this.activeInfoTab === "contact") {
      this.renderInfoContent();
    }
  }

  setOnlineCount(count: number | null): void {
    this.onlineCount = count;
    this.renderOnlineCount();
  }

  setPartnerCountry(countryCode: string | null): void {
    this.partnerCountryCode = countryCode;
    this.renderPartnerCountry();
  }

  setPhase(phase: ChatPhase): void {
    this.phase = phase;
    const isLanding = phase === "landing";
    this.landingScreen.classList.toggle("hidden", !isLanding);
    this.chatScreen.classList.toggle("hidden", isLanding);
    this.drawerStatusGroup.classList.toggle("hidden", isLanding);
    this.statusPill.classList.toggle("hidden", isLanding);
    this.chatToolbar.classList.toggle("hidden", phase !== "matched");
    this.setMenuOpen(false);
    this.renderOnlineCount();
    if (phase !== "matched") {
      this.partnerCountryCode = null;
      this.setTyping(false);
      this.setReplyTarget(null);
      this.closePickers();
      this.hideGamePanel();
      if (this.reportDialog.open) {
        this.reportDialog.close();
      }
    } else {
      this.renderPartnerCountry();
    }
    this.updateControls();
  }

  setConnectionStatus(status: ConnectionStatus): void {
    this.connStatus = status;
    this.statusDot.className = `dot ${status}`;
    this.renderConnectionText();
    this.updateControls();
  }

  setE2EEStatus(status: E2EEStatus): void {
    this.e2eeStatus = status;
    this.inputReady = status === "ready";
    this.e2eePill.classList.toggle("hidden", status === "hidden");
    this.e2eePill.classList.toggle("ready", status === "ready");
    this.renderE2EEText();
    this.updateControls();
    if (this.inputReady) {
      this.messageInput.focus();
    }
  }

  setTyping(active: boolean): void {
    this.typingBar.classList.toggle("hidden", !active);
    this.partnerTypingPill.classList.toggle("hidden", !active);
    if (active) {
      this.scrollToBottom();
    }
  }

  clearMessages(): void {
    this.messagesEl.textContent = "";
    this.setTyping(false);
  }

  private buildReplyQuote(replyTo: ReplyPreview): HTMLButtonElement {
    const t = DICT[this.locale];
    const quote = document.createElement("button");
    quote.type = "button";
    quote.className = "reply-quote";

    const who = document.createElement("span");
    who.className = "reply-quote-who";
    who.dataset.replyFrom = replyTo.from;
    who.textContent = replyTo.from === "me" ? t.rpsYouLabel : t.rpsPartnerLabel;

    const snippet = document.createElement("span");
    snippet.className = "reply-quote-text";
    snippet.textContent = replyTo.text;

    quote.appendChild(who);
    quote.appendChild(snippet);
    quote.addEventListener("click", () => this.scrollToMessage(replyTo.id));
    return quote;
  }

  private buildReplyTrigger(reply: ReplyPreview): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "reply-trigger";
    btn.title = DICT[this.locale].replyBtnTitle;
    btn.setAttribute("aria-label", DICT[this.locale].replyBtnTitle);
    btn.textContent = "↩";
    btn.addEventListener("click", () => {
      if (this.canSendMessage()) {
        this.callbacks.onReplySelect(reply);
      }
    });
    return btn;
  }

  private attachSwipeToReply(
    row: HTMLDivElement,
    wrap: HTMLDivElement,
    reply: ReplyPreview,
  ): void {
    const hint = document.createElement("span");
    hint.className = "swipe-hint";
    hint.setAttribute("aria-hidden", "true");
    hint.textContent = "↩";
    row.appendChild(hint);

    const SWIPE_THRESHOLD_PX = 42;
    const MAX_DRAG_PX = 64;
    let startX = 0;
    let startY = 0;
    let axis: "none" | "x" | "y" = "none";
    let offsetX = 0;
    let triggeredHaptic = false;

    const resetVisuals = (): void => {
      wrap.classList.add("snap-back");
      wrap.style.transform = "";
      hint.style.opacity = "0";
      hint.style.transform = "translateY(-50%) scale(0.7)";
      hint.classList.remove("ready", "right");
      axis = "none";
      offsetX = 0;
      triggeredHaptic = false;
    };

    wrap.addEventListener(
      "touchstart",
      (event) => {
        if (event.touches.length !== 1 || !this.canSendMessage()) {
          return;
        }
        const touch = event.touches[0]!;
        startX = touch.clientX;
        startY = touch.clientY;
        axis = "none";
        offsetX = 0;
        triggeredHaptic = false;
        wrap.classList.remove("snap-back");
      },
      { passive: true },
    );

    wrap.addEventListener(
      "touchmove",
      (event) => {
        if (event.touches.length !== 1 || axis === "y" || !this.canSendMessage()) {
          return;
        }
        const touch = event.touches[0]!;
        const dx = touch.clientX - startX;
        const dy = touch.clientY - startY;

        if (axis === "none") {
          if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
            return;
          }
          if (Math.abs(dx) > Math.abs(dy) * 1.2) {
            axis = "x";
          } else {
            axis = "y";
            return;
          }
        }

        event.preventDefault();
        const damped = Math.sign(dx) * Math.min(Math.abs(dx) * 0.65, MAX_DRAG_PX);
        offsetX = damped;
        wrap.style.transform = `translateX(${damped}px)`;

        const progress = Math.min(Math.abs(damped) / SWIPE_THRESHOLD_PX, 1);
        const isReady = Math.abs(damped) >= SWIPE_THRESHOLD_PX;
        hint.classList.toggle("right", damped < 0);
        hint.classList.toggle("ready", isReady);
        hint.style.opacity = String(progress);
        hint.style.transform = `translateY(-50%) scale(${(0.7 + progress * 0.35).toFixed(2)})`;

        if (isReady && !triggeredHaptic) {
          triggeredHaptic = true;
          if (typeof navigator.vibrate === "function") {
            try {
              navigator.vibrate(10);
            } catch {
              // Ignore unsupported vibration
            }
          }
        }
      },
      { passive: false },
    );

    const finishSwipe = (cancelled: boolean): void => {
      const shouldReply =
        !cancelled && axis === "x" && Math.abs(offsetX) >= SWIPE_THRESHOLD_PX && this.canSendMessage();
      resetVisuals();
      if (shouldReply) {
        this.callbacks.onReplySelect(reply);
      }
    };

    wrap.addEventListener("touchend", () => finishSwipe(false), { passive: true });
    wrap.addEventListener("touchcancel", () => finishSwipe(true), { passive: true });
  }

  private scrollToMessage(msgId: string): void {
    const rows = this.messagesEl.querySelectorAll<HTMLElement>("[data-msg-id]");
    for (const row of rows) {
      if (row.dataset.msgId === msgId) {
        row.scrollIntoView({ behavior: "smooth", block: "center" });
        row.classList.remove("msg-flash");
        void row.offsetWidth;
        row.classList.add("msg-flash");
        return;
      }
    }
  }

  appendChatMessage(
    sender: "me" | "partner",
    text: string,
    options?: { msgId?: string; replyTo?: ReplyPreview },
  ): void {
    const row = document.createElement("div");
    row.className = `msg-row ${sender}`;
    if (options?.msgId) {
      row.dataset.msgId = options.msgId;
    }

    const wrap = document.createElement("div");
    wrap.className = "msg-wrap";

    const bubble = document.createElement("div");
    bubble.className = "bubble";

    if (options?.replyTo) {
      bubble.appendChild(this.buildReplyQuote(options.replyTo));
    }

    const body = document.createElement("span");
    // Security invariant (PRD Section 6): render chat messages strictly via textContent.
    body.textContent = text;
    bubble.appendChild(body);
    wrap.appendChild(bubble);

    if (options?.msgId) {
      const replyPreview: ReplyPreview = {
        id: options.msgId,
        from: sender,
        text: text.slice(0, MAX_REPLY_TEXT_CHARS),
      };
      wrap.appendChild(this.buildReplyTrigger(replyPreview));
      this.attachSwipeToReply(row, wrap, replyPreview);
    }

    row.appendChild(wrap);
    this.messagesEl.appendChild(row);
    this.scrollToBottom();
  }

  appendReactionMessage(
    sender: "me" | "partner",
    reactionId: ReactionId,
    options?: { msgId?: string; replyTo?: ReplyPreview },
  ): void {
    const row = document.createElement("div");
    row.className = `msg-row ${sender}`;
    if (options?.msgId) {
      row.dataset.msgId = options.msgId;
    }

    const wrap = document.createElement("div");
    wrap.className = "msg-wrap";

    const card = document.createElement("div");
    card.className = "reaction-card";

    if (options?.replyTo) {
      card.appendChild(this.buildReplyQuote(options.replyTo));
    }

    const glyph = document.createElement("span");
    glyph.className = `reaction-glyph rx-${reactionId}`;
    glyph.textContent = REACTION_GLYPHS[reactionId];

    const label = document.createElement("span");
    label.className = "reaction-label";
    label.dataset.rxId = reactionId;
    label.textContent = DICT[this.locale].reactions[reactionId];

    card.appendChild(glyph);
    card.appendChild(label);
    wrap.appendChild(card);

    if (options?.msgId) {
      const replyPreview: ReplyPreview = {
        id: options.msgId,
        from: sender,
        text: `${REACTION_GLYPHS[reactionId]} ${DICT[this.locale].reactions[reactionId]}`,
      };
      wrap.appendChild(this.buildReplyTrigger(replyPreview));
      this.attachSwipeToReply(row, wrap, replyPreview);
    }

    row.appendChild(wrap);
    this.messagesEl.appendChild(row);
    this.scrollToBottom();
  }

  renderTttGame(view: TttViewState): void {
    this.lastTttView = view;
    this.lastRpsView = null;
    this.closePickers();
    this.gamePanel.classList.remove("hidden");

    const t = DICT[this.locale];
    this.gameTitle.textContent = t.gameTttName;

    if (view.winner === "draw") {
      this.gameStatus.textContent = t.gameDraw;
    } else if (view.winner) {
      this.gameStatus.textContent = view.winner === view.myMark ? t.gameYouWin : t.gamePartnerWin;
    } else {
      const turnText = view.turn === view.myMark ? `${t.gameYourTurn} (${view.myMark})` : t.gamePartnerTurn;
      this.gameStatus.textContent = turnText;
    }

    this.gameReplay.classList.toggle("hidden", view.winner === null);
    this.gameReplay.textContent = t.gameReplay;

    this.gameBody.textContent = "";
    const grid = document.createElement("div");
    grid.className = "ttt-grid";

    const canMove = view.winner === null && view.turn === view.myMark;
    for (let i = 0; i < 9; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isWinCell = view.winLine !== null && view.winLine.includes(i);
      btn.className = isWinCell ? "ttt-cell win" : "ttt-cell";
      const cellVal = view.board[i] ?? null;
      btn.textContent = cellVal ?? "";
      btn.disabled = !canMove || cellVal !== null;
      const cellIndex = i;
      btn.addEventListener("click", () => this.callbacks.onTttCellClick(cellIndex));
      grid.appendChild(btn);
    }

    this.gameBody.appendChild(grid);
  }

  renderRpsGame(view: RpsViewState): void {
    this.lastRpsView = view;
    this.lastTttView = null;
    this.closePickers();
    this.gamePanel.classList.remove("hidden");

    const t = DICT[this.locale];
    this.gameTitle.textContent = t.gameRpsName;

    if (view.invalidProof) {
      this.gameStatus.textContent = t.rpsInvalidProof;
    } else if (view.outcome === "me") {
      this.gameStatus.textContent = t.gameYouWin;
    } else if (view.outcome === "partner") {
      this.gameStatus.textContent = t.gamePartnerWin;
    } else if (view.outcome === "draw") {
      this.gameStatus.textContent = t.gameDraw;
    } else if (view.myChoice) {
      this.gameStatus.textContent = t.rpsWaitingPartner;
    } else if (view.partnerCommitted) {
      this.gameStatus.textContent = t.rpsPartnerReady;
    } else {
      this.gameStatus.textContent = t.rpsPickPrompt;
    }

    const finished = view.outcome !== null || view.invalidProof;
    this.gameReplay.classList.toggle("hidden", !finished);
    this.gameReplay.textContent = t.gameReplay;

    this.gameBody.textContent = "";
    const wrap = document.createElement("div");
    wrap.className = "rps-wrap";

    const row = document.createElement("div");
    row.className = "rps-choices";
    const choices: readonly RpsChoice[] = ["rock", "paper", "scissors"];
    for (const choice of choices) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = view.myChoice === choice ? "rps-btn selected" : "rps-btn";
      btn.textContent = t.rpsChoices[choice];
      btn.disabled = view.myChoice !== null || finished;
      btn.addEventListener("click", () => this.callbacks.onRpsPick(choice));
      row.appendChild(btn);
    }
    wrap.appendChild(row);

    if (view.myChoice && view.partnerChoice && !view.invalidProof) {
      const reveal = document.createElement("div");
      reveal.className = "rps-reveal";
      reveal.textContent = `${t.rpsYouLabel}: ${t.rpsChoices[view.myChoice]}  vs  ${t.rpsPartnerLabel}: ${t.rpsChoices[view.partnerChoice]}`;
      wrap.appendChild(reveal);
    }

    this.gameBody.appendChild(wrap);
  }

  hideGamePanel(): void {
    this.lastTttView = null;
    this.lastRpsView = null;
    this.gamePanel.classList.add("hidden");
    this.gameBody.textContent = "";
  }

  closePickers(): void {
    this.gifTray.classList.add("hidden");
    this.gameMenu.classList.add("hidden");
  }

  appendSystemMessage(key: SystemMsgKey, isError = false): void {
    const row = document.createElement("div");
    row.className = "msg-row system";

    const note = document.createElement("div");
    note.className = isError ? "system-note error" : "system-note";
    note.dataset.sysKey = key;
    note.textContent = DICT[this.locale][key];

    row.appendChild(note);
    this.messagesEl.appendChild(row);
    this.scrollToBottom();
  }

  clearInput(): void {
    this.messageInput.value = "";
    this.updateCharCount();
    this.updateSendButton();
  }

  openInfoPage(tab: InfoTab): void {
    this.activeInfoTab = tab;
    this.renderInfoTabs();
    this.renderInfoContent();
    if (!this.infoDialog.open) {
      this.infoDialog.showModal();
    }
  }

  private closeInfoDialog(): void {
    if (this.infoDialog.open) {
      this.infoDialog.close();
    }
    if (window.location.hash === "#rules" || window.location.hash === "#privacy" || window.location.hash === "#contact") {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  private syncHashRoute(): void {
    const hash = window.location.hash;
    if (hash === "#rules") {
      this.openInfoPage("rules");
    } else if (hash === "#privacy") {
      this.openInfoPage("privacy");
    } else if (hash === "#contact") {
      this.openInfoPage("contact");
    }
  }

  private openReportModal(): void {
    if (this.phase !== "matched") {
      return;
    }
    this.reportReason.value = "harassment";
    // Privacy invariant (PRD Fase 2): evidence opt-in MUST default to unchecked.
    this.reportIncludeEvidence.checked = false;
    this.reportDialog.showModal();
  }

  private bindEvents(): void {
    this.menuBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = this.navDrawer.classList.contains("hidden");
      this.setMenuOpen(willOpen);
    });

    document.addEventListener("click", (event) => {
      if (this.navDrawer.classList.contains("hidden")) {
        return;
      }
      const target = event.target as Node | null;
      if (target && !this.navDrawer.contains(target) && !this.menuBtn.contains(target)) {
        this.setMenuOpen(false);
      }
    });

    this.langToggle.addEventListener("click", () => {
      this.locale = this.locale === "id" ? "en" : "id";
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, this.locale);
      } catch {
        // Ignore storage access errors
      }
      this.renderLocale();
    });

    this.infoBtn.addEventListener("click", () => {
      this.setMenuOpen(false);
      this.openInfoPage("rules");
    });

    const infoTriggers = [this.linkRules, this.linkPrivacy, this.linkContact, this.tabRules, this.tabPrivacy, this.tabContact];
    for (const trigger of infoTriggers) {
      trigger.addEventListener("click", (event) => {
        event.preventDefault();
        const tab = trigger.dataset.infoTab as InfoTab | undefined;
        if (tab) {
          this.openInfoPage(tab);
        }
      });
    }

    this.infoClose.addEventListener("click", () => this.closeInfoDialog());
    this.infoDialog.addEventListener("cancel", () => this.closeInfoDialog());
    window.addEventListener("hashchange", () => this.syncHashRoute());

    const onConsentChange = () => this.updateStartButtonState();
    this.agreeRules.addEventListener("change", onConsentChange);
    this.agreeAge.addEventListener("change", onConsentChange);

    this.startBtn.addEventListener("click", () => {
      if (this.canStart() && !this.isHoneypotFilled()) {
        this.callbacks.onStart();
      }
    });

    this.replyCancelBtn.addEventListener("click", () => {
      this.setReplyTarget(null);
      this.callbacks.onReplyCancel();
    });

    this.actionBtn.addEventListener("click", () => {
      this.callbacks.onAction();
    });

    this.gifBtn.addEventListener("click", () => {
      if (!this.canSendMessage()) {
        return;
      }
      const nextHidden = !this.gifTray.classList.contains("hidden");
      this.closePickers();
      this.gifTray.classList.toggle("hidden", nextHidden);
    });

    this.gameBtn.addEventListener("click", () => {
      if (!this.canSendMessage()) {
        return;
      }
      const nextHidden = !this.gameMenu.classList.contains("hidden");
      this.closePickers();
      this.gameMenu.classList.toggle("hidden", nextHidden);
    });

    this.startTttBtn.addEventListener("click", () => {
      this.closePickers();
      this.callbacks.onStartGame("ttt");
    });

    this.startRpsBtn.addEventListener("click", () => {
      this.closePickers();
      this.callbacks.onStartGame("rps");
    });

    this.gameReplay.addEventListener("click", () => {
      this.callbacks.onReplayGame();
    });

    this.gameClose.addEventListener("click", () => {
      this.hideGamePanel();
      this.callbacks.onCloseGame();
    });

    this.blockBtn.addEventListener("click", () => {
      if (this.phase === "matched") {
        this.callbacks.onBlock();
      }
    });

    this.reportBtn.addEventListener("click", () => {
      this.openReportModal();
    });

    this.reportClose.addEventListener("click", () => this.reportDialog.close());
    this.reportCancel.addEventListener("click", () => this.reportDialog.close());

    this.reportForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const reason = this.reportReason.value as ReportReason;
      const includeEvidence = this.reportIncludeEvidence.checked;
      this.reportDialog.close();
      this.callbacks.onReportSubmit(reason, includeEvidence);
    });

    this.messageInput.addEventListener("focus", () => {
      this.setMenuOpen(false);
      window.requestAnimationFrame(() => this.scrollToBottom());
    });

    this.messageInput.addEventListener("input", () => {
      this.updateCharCount();
      this.updateSendButton();
      this.callbacks.onInputChange(this.messageInput.value);
    });

    this.composer.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!this.canSendMessage()) {
        return;
      }
      const trimmed = this.messageInput.value.trim();
      if (trimmed.length === 0) {
        return;
      }
      const bounded = trimmed.slice(0, MAX_MESSAGE_CHARS);
      this.clearInput();
      this.callbacks.onSend(bounded);
    });

    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!this.navDrawer.classList.contains("hidden")) {
          event.preventDefault();
          this.setMenuOpen(false);
          return;
        }
        if (this.activeReply !== null) {
          event.preventDefault();
          this.setReplyTarget(null);
          this.callbacks.onReplyCancel();
          return;
        }
        if (this.phase === "matched" && !this.reportDialog.open && !this.infoDialog.open) {
          event.preventDefault();
          this.callbacks.onEscapeKey();
        }
      }
    });
  }

  private canStart(): boolean {
    const consentsOk = this.agreeRules.checked && this.agreeAge.checked;
    const captchaOk = !this.turnstileRequired || this.turnstileReady;
    return consentsOk && captchaOk;
  }

  private updateStartButtonState(): void {
    this.startBtn.disabled = !this.canStart();
  }

  private canSendMessage(): boolean {
    return this.phase === "matched" && this.connStatus === "connected" && this.inputReady;
  }

  private updateControls(): void {
    const t = DICT[this.locale];
    const connected = this.connStatus === "connected";

    if (this.phase === "matched") {
      this.actionBtn.textContent = t.skipBtn;
      this.actionBtn.title = "Skip (Esc)";
      this.actionBtn.className = "btn btn-secondary action-btn";
      this.actionBtn.disabled = !connected;
    } else if (this.phase === "waiting") {
      this.actionBtn.textContent = t.waitingBtn;
      this.actionBtn.removeAttribute("title");
      this.actionBtn.className = "btn btn-secondary action-btn";
      this.actionBtn.disabled = true;
    } else {
      this.actionBtn.textContent = t.findAgainBtn;
      this.actionBtn.removeAttribute("title");
      this.actionBtn.className = "btn btn-primary action-btn";
      this.actionBtn.disabled = !connected;
    }

    const canType = this.canSendMessage();
    this.messageInput.disabled = !canType;
    this.gifBtn.disabled = !canType;
    this.gameBtn.disabled = !canType;
    if (!canType) {
      this.closePickers();
    }
    if (this.phase === "matched") {
      this.messageInput.placeholder = this.inputReady ? t.inputPlaceholderReady : t.inputPlaceholderWaitKey;
    } else {
      this.messageInput.placeholder = t.inputPlaceholderIdle;
    }

    this.updateSendButton();
  }

  private updateSendButton(): void {
    const hasText = this.messageInput.value.trim().length > 0;
    this.sendBtn.disabled = !(this.canSendMessage() && hasText);
  }

  private updateCharCount(): void {
    const len = this.messageInput.value.length;
    if (len >= MAX_MESSAGE_CHARS - 150) {
      this.charCount.textContent = `${len}/${MAX_MESSAGE_CHARS}`;
      this.charCount.classList.remove("hidden");
    } else {
      this.charCount.classList.add("hidden");
    }
  }

  private renderConnectionText(): void {
    const t = DICT[this.locale];
    switch (this.connStatus) {
      case "connected":
        this.statusText.textContent = t.statusConnected;
        break;
      case "connecting":
        this.statusText.textContent = t.statusConnecting;
        break;
      case "reconnecting":
        this.statusText.textContent = t.statusReconnecting;
        break;
      case "disconnected":
        this.statusText.textContent = t.statusDisconnected;
        break;
    }
  }

  private renderOnlineCount(): void {
    const show = this.phase !== "landing" && this.onlineCount !== null && this.onlineCount >= 0;
    this.onlinePill.classList.toggle("hidden", !show);
    if (show && this.onlineCount !== null) {
      this.onlineText.textContent = `${this.onlineCount} ${DICT[this.locale].onlineLabel}`;
    }
  }

  private renderPartnerCountry(): void {
    const info = formatPartnerCountry(this.partnerCountryCode, this.locale);
    this.countryFlag.classList.toggle("hidden", !info.known);
    this.countryGlobe.classList.toggle("hidden", info.known);
    this.countryFlag.textContent = "";

    if (info.known && info.code) {
      const svgFlag = createCountryFlagSvg(info.code);
      if (svgFlag) {
        this.countryFlag.appendChild(svgFlag);
      } else {
        this.countryFlag.textContent = info.flag ?? "";
      }
      this.countryName.textContent = info.code;
      this.countryName.classList.add("country-code");
      this.partnerCountryEl.title = info.name;
      this.partnerCountryEl.setAttribute("aria-label", `${info.name} (${info.code})`);
    } else {
      this.countryName.textContent = info.name;
      this.countryName.classList.remove("country-code");
      this.partnerCountryEl.removeAttribute("title");
      this.partnerCountryEl.setAttribute("aria-label", info.name);
    }
  }

  private renderE2EEText(): void {
    const t = DICT[this.locale];
    if (this.e2eeStatus === "ready") {
      this.e2eeText.textContent = t.e2eeReady;
    } else if (this.e2eeStatus === "handshaking") {
      this.e2eeText.textContent = t.e2eeHandshaking;
    } else {
      this.e2eeText.textContent = "";
    }
  }

  private renderInfoTabs(): void {
    this.tabRules.classList.toggle("active", this.activeInfoTab === "rules");
    this.tabPrivacy.classList.toggle("active", this.activeInfoTab === "privacy");
    this.tabContact.classList.toggle("active", this.activeInfoTab === "contact");
    this.tabRules.setAttribute("aria-selected", String(this.activeInfoTab === "rules"));
    this.tabPrivacy.setAttribute("aria-selected", String(this.activeInfoTab === "privacy"));
    this.tabContact.setAttribute("aria-selected", String(this.activeInfoTab === "contact"));
  }

  private renderInfoContent(): void {
    const t = DICT[this.locale];
    this.infoBody.textContent = "";

    if (this.activeInfoTab === "rules") {
      const h = document.createElement("h3");
      h.textContent = t.infoRulesTitle;
      const ul = document.createElement("ul");
      for (const item of t.infoRulesItems) {
        const li = document.createElement("li");
        li.textContent = item;
        ul.appendChild(li);
      }
      const p = document.createElement("p");
      p.textContent = t.infoRulesEnforcement;
      this.infoBody.appendChild(h);
      this.infoBody.appendChild(ul);
      this.infoBody.appendChild(p);
      return;
    }

    if (this.activeInfoTab === "privacy") {
      const h = document.createElement("h3");
      h.textContent = t.infoPrivacyTitle;
      const ul = document.createElement("ul");
      for (const item of t.infoPrivacyItems) {
        const li = document.createElement("li");
        li.textContent = item;
        ul.appendChild(li);
      }
      const warn = document.createElement("div");
      warn.className = "info-warning";
      warn.textContent = t.infoPrivacyMitmWarning;
      this.infoBody.appendChild(h);
      this.infoBody.appendChild(ul);
      this.infoBody.appendChild(warn);
      return;
    }

    const h = document.createElement("h3");
    h.textContent = t.infoContactTitle;
    const pBody = document.createElement("p");
    pBody.textContent = t.infoContactBody;

    const mailLink = document.createElement("a");
    mailLink.className = "contact-email";
    mailLink.href = `mailto:${this.contactEmail}`;
    mailLink.textContent = this.contactEmail;

    const pUnderage = document.createElement("p");
    pUnderage.className = "info-warning";
    pUnderage.textContent = t.infoContactUnderage;

    const pAppeal = document.createElement("p");
    pAppeal.textContent = t.infoContactAppeal;

    this.infoBody.appendChild(h);
    this.infoBody.appendChild(pBody);
    this.infoBody.appendChild(mailLink);
    this.infoBody.appendChild(pUnderage);
    this.infoBody.appendChild(pAppeal);
  }

  private renderLocale(): void {
    const t = DICT[this.locale];
    document.documentElement.lang = this.locale;
    document.title = t.pageTitle;

    this.langToggle.textContent = t.langSwitchLabel;
    this.infoBtn.textContent = t.infoBtn;
    this.landingTitle.textContent = t.landingTitle;
    this.landingSubtitle.textContent = t.landingSubtitle;
    this.rulesHeading.textContent = t.rulesHeading;

    this.rulesList.textContent = "";
    for (const rule of t.rules) {
      const li = document.createElement("li");
      li.textContent = rule;
      this.rulesList.appendChild(li);
    }

    this.agreeRulesLabel.textContent = t.agreeRules;
    this.agreeAgeLabel.textContent = t.agreeAge;
    this.startBtn.textContent = t.startBtn;
    this.linkRules.textContent = t.linkRules;
    this.linkPrivacy.textContent = t.linkPrivacy;
    this.linkContact.textContent = t.linkContact;
    this.tabRules.textContent = t.linkRules;
    this.tabPrivacy.textContent = t.linkPrivacy;
    this.tabContact.textContent = t.linkContact;

    this.blockBtn.textContent = t.blockBtn;
    this.reportBtn.textContent = t.reportBtn;
    this.sendBtn.textContent = t.sendBtn;
    this.typingText.textContent = t.typingText;
    this.partnerTypingShort.textContent = t.typingShort;

    this.reportTitle.textContent = t.reportTitle;
    this.reportDesc.textContent = t.reportDesc;
    this.reportReasonLabel.textContent = t.reportReasonLabel;
    this.optHarassment.textContent = t.reasons.harassment;
    this.optSexual.textContent = t.reasons.sexual;
    this.optUnderage.textContent = t.reasons.underage;
    this.optSpam.textContent = t.reasons.spam;
    this.optOther.textContent = t.reasons.other;
    this.reportEvidenceLabel.textContent = t.reportEvidenceLabel;
    this.reportEvidenceNote.textContent = t.reportEvidenceNote;
    this.reportCancel.textContent = t.reportCancel;
    this.reportSubmit.textContent = t.reportSubmit;

    const sysNotes = this.messagesEl.querySelectorAll<HTMLElement>("[data-sys-key]");
    for (const note of sysNotes) {
      const key = note.dataset.sysKey as SystemMsgKey | undefined;
      if (key && key in t) {
        note.textContent = t[key];
      }
    }

    this.renderGifTray();
    this.startTttBtn.textContent = `✕○ ${t.gameTttName}`;
    this.startRpsBtn.textContent = `✊✋✌️ ${t.gameRpsName}`;

    const rxLabels = this.messagesEl.querySelectorAll<HTMLElement>("[data-rx-id]");
    for (const el of rxLabels) {
      const id = el.dataset.rxId as ReactionId | undefined;
      if (id && id in t.reactions) {
        el.textContent = t.reactions[id];
      }
    }

    const replyWhos = this.messagesEl.querySelectorAll<HTMLElement>("[data-reply-from]");
    for (const el of replyWhos) {
      el.textContent = el.dataset.replyFrom === "me" ? t.rpsYouLabel : t.rpsPartnerLabel;
    }

    if (this.activeReply) {
      this.replyBarWho.textContent =
        this.activeReply.from === "me" ? t.replyToMe : t.replyToPartner;
    }

    if (this.lastTttView) {
      this.renderTttGame(this.lastTttView);
    } else if (this.lastRpsView) {
      this.renderRpsGame(this.lastRpsView);
    }

    this.renderConnectionText();
    this.renderOnlineCount();
    this.renderPartnerCountry();
    this.renderE2EEText();
    this.renderInfoTabs();
    if (this.infoDialog.open) {
      this.renderInfoContent();
    }
    this.updateControls();
  }

  private renderGifTray(): void {
    const t = DICT[this.locale];
    this.gifTray.textContent = "";
    for (const id of REACTION_IDS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "picker-btn";
      btn.textContent = `${REACTION_GLYPHS[id]} ${t.reactions[id]}`;
      btn.addEventListener("click", () => {
        this.closePickers();
        this.callbacks.onSendReaction(id, t.reactions[id]);
      });
      this.gifTray.appendChild(btn);
    }
  }

  private scrollToBottom(): void {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
