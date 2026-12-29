export type ServerLocale = 'id' | 'en';

export function normalizeServerLocale(raw: unknown, acceptLanguage?: string | null): ServerLocale {
  if (raw === 'en') return 'en';
  if (raw === 'id') return 'id';
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean.startsWith('en')) return 'en';
    if (clean.startsWith('id')) return 'id';
  }
  const accept = String(acceptLanguage || '').toLowerCase();
  if (accept.startsWith('en')) return 'en';
  return 'id';
}

export const SERVER_COPY = {
  id: {
    planHeading: 'Rencana Eksekusi Terstruktur:',
    planStepPending: 'Menunggu',
    planStepInProgress: 'Sedang berjalan',
    planStepDone: 'Selesai',
    planStepSkipped: 'Dilewati',
    planStepFailed: 'Gagal',
    statusNoWriteRetry: 'AI belum menulis file. Mencoba ulang otomatis...',
    statusFailoverSwitch: 'Model {from} mengalami gangguan ({reason}). Beralih otomatis ke {to}...',
    statusCompacting: 'Meringkas konteks percakapan agar tetap akurat dan hemat token...',
    statusLoopStopped: 'Loop dihentikan otomatis: {reason}',
    statusStepLimit: 'Batas langkah tercapai pada giliran ini. Anda dapat melanjutkan dari checkpoint.',
    statusCostBudget: 'Batas anggaran biaya giliran tercapai (${cost}). Anda dapat melanjutkan dari checkpoint.',
    statusAborted: 'Permintaan dihentikan oleh pengguna.',
    statusTimedOut: 'Permintaan melewati batas waktu sebelum selesai.',
    errInvalidPrompt: 'Prompt wajib berupa teks yang tidak kosong.',
    errSessionActive: 'Sesi AI sedang berjalan untuk proyek ini. Tunggu hingga selesai atau klik Hentikan terlebih dahulu.',
    errPromptTooLong: 'Prompt melebihi batas maksimal {max} karakter.',
    errImageMustBeBase64: 'Lampiran gambar harus berupa string base64.',
    errImageTooLarge: 'Ukuran lampiran gambar melebihi batas maksimal 10 MB.',
    errUnsupportedImage: 'Format gambar tidak didukung. Gunakan PNG, JPEG, WebP, atau GIF.',
    errMissingKey: 'API key provider belum dikonfigurasi.',
    errRateLimited: 'Terlalu banyak permintaan ke model AI. Tunggu sebentar lalu coba lagi.',
    errProviderStream: 'Terjadi kesalahan saat menerima respons dari provider AI: {message}',
    noChangeWarning: 'Tidak ada file proyek yang diubah pada giliran ini.',
    subagentHeader: 'Instruksi Bahasa Subagent',
    checklistPrefix: 'Daftar Periksa Kebutuhan',
  },
  en: {
    planHeading: 'Structured Execution Plan:',
    planStepPending: 'Pending',
    planStepInProgress: 'In progress',
    planStepDone: 'Done',
    planStepSkipped: 'Skipped',
    planStepFailed: 'Failed',
    statusNoWriteRetry: 'No file changes written yet. Retrying automatically...',
    statusFailoverSwitch: 'Model {from} hit an error ({reason}). Switching automatically to {to}...',
    statusCompacting: 'Compacting conversation context to keep accuracy and token efficiency...',
    statusLoopStopped: 'Loop stopped automatically: {reason}',
    statusStepLimit: 'Step limit reached for this turn. You can continue from the checkpoint.',
    statusCostBudget: 'Turn cost budget reached (${cost}). You can continue from the checkpoint.',
    statusAborted: 'Request stopped by user.',
    statusTimedOut: 'Request timed out before completing.',
    errInvalidPrompt: 'Prompt must be a non-empty string.',
    errSessionActive: 'An AI session is already running for this project. Wait for it to finish or click Stop first.',
    errPromptTooLong: 'Prompt exceeds the maximum limit of {max} characters.',
    errImageMustBeBase64: 'Image attachment must be a base64 string.',
    errImageTooLarge: 'Image attachment exceeds the 10 MB limit.',
    errUnsupportedImage: 'Unsupported image format. Use PNG, JPEG, WebP, or GIF.',
    errMissingKey: 'Provider API key is not configured.',
    errRateLimited: 'Too many requests to the AI model. Please wait a moment and try again.',
    errProviderStream: 'An error occurred while streaming from the AI provider: {message}',
    noChangeWarning: 'No project files were modified during this turn.',
    subagentHeader: 'Subagent Language Instruction',
    checklistPrefix: 'Requirement Checklist',
  },
} as const satisfies Record<ServerLocale, Record<string, string>>;

export type ServerCopyKey = keyof (typeof SERVER_COPY)['id'];

export function tServer(
  locale: ServerLocale,
  key: ServerCopyKey,
  vars?: Record<string, string | number>
): string {
  const table = SERVER_COPY[locale] || SERVER_COPY.id;
  let out: string = table[key] ?? SERVER_COPY.id[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
}

export function buildLanguageDirective(locale: ServerLocale): string {
  if (locale === 'en') {
    return [
      '[LANGUAGE POLICY — ENGLISH]',
      'From the very first token, write ALL user-visible text strictly in clear, concise **English**: opening sentences, brief pre-tool progress narration, intermediate updates, plans, status summaries, headings, review notes, error explanations, and final reports.',
      'Do NOT open a turn or step in another language.',
      'Keep tool-call JSON structures, source code, identifiers, file paths, shell commands, and verbatim compiler/runtime log lines untranslated.',
      'Apply this language policy identically even if a model failover occurs mid-turn or skills/context files are in another language.',
    ].join('\n');
  }
  return [
    '[KEBIJAKAN BAHASA — BAHASA INDONESIA]',
    'Sejak token pertama, tulis SELURUH teks yang terlihat pengguna secara konsisten dalam **Bahasa Indonesia** yang jelas, ringkas, dan natural: kalimat pembuka, narasi progres singkat sebelum memanggil tool, pembaruan antar-langkah, rencana, ringkasan status, heading, catatan review, penjelasan error, dan laporan akhir.',
    'DILARANG membuka giliran atau langkah dengan kalimat berbahasa Inggris (contoh yang dilarang: "I\'ll start by...", "Let me inspect...", "Next, I will...").',
    'JANGAN menerjemahkan struktur JSON tool call, kode sumber, identifier, path file, perintah shell, atau pesan log asli dari compiler/runtime.',
    'Terapkan kebijakan bahasa ini secara konsisten meskipun terjadi failover model di tengah giliran atau panduan/file konteks proyek berbahasa Inggris.',
  ].join('\n');
}

export function buildFinalAnswerFormatDirective(locale: ServerLocale, isTaskTurn: boolean): string {
  if (!isTaskTurn) {
    return locale === 'en'
      ? '[RESPONSE STYLE]\nFor normal questions or discussions, reply directly and concisely in plain Markdown without forcing a rigid build-report template.'
      : '[GAYA JAWABAN]\nUntuk pertanyaan biasa atau diskusi, jawab langsung secara ringkas dengan Markdown rapi tanpa memaksakan template laporan build.';
  }
  return locale === 'en'
    ? [
        '[FINAL REPORT FORMAT — TASK RUN]',
        'End completed task runs with a concise report using these Markdown sections (skip "Unfinished" if nothing remains):',
        '- **Result**: 1–2 sentences summarizing what was done.',
        '- **Changed files**: bullet list of modified/created file paths.',
        '- **How to run**: exact runnable command(s) in a fenced code block.',
        '- **Verification**: concrete commands/tests run and exact outcomes.',
        '- **Unfinished** (only if applicable): anything blocked or not tested.',
        'Never include raw tool JSON or internal XML tags in the final answer.',
      ].join('\n')
    : [
        '[FORMAT LAPORAN AKHIR — TUGAS EKSEKUSI]',
        'Tutup tugas yang selesai dengan laporan ringkas memakai bagian Markdown berikut (lewati "Belum selesai" bila semua beres):',
        '- **Hasil**: 1–2 kalimat ringkasan perubahan.',
        '- **File yang berubah**: daftar path file yang dibuat/diubah.',
        '- **Cara menjalankan**: perintah eksak di dalam blok kode.',
        '- **Bukti verifikasi**: perintah/tes yang dijalankan beserta hasil aslinya.',
        '- **Belum selesai** (bila ada): hal yang belum teruji atau terblokir.',
        'Jangan sertakan JSON tool mentah atau tag XML internal di jawaban akhir.',
      ].join('\n');
}

/**
 * Strips any leaked internal XML tags or standalone raw tool-call JSON envelopes
 * outside fenced code blocks so chat answers stay clean and user-readable.
 */
export function sanitizeAssistantOutputForDisplay(raw: string): string {
  if (!raw) return '';
  const parts = raw.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        return part;
      }
      let cleaned = part;
      // Strip internal XML wrappers if ever echoed by a model
      cleaned = cleaned.replace(
        /<(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)\b[^>]*>[\s\S]*?<\/(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)>/gi,
        ''
      );
      cleaned = cleaned.replace(
        /<\/?(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)\b[^>]*>/gi,
        ''
      );
      // Strip stray standalone raw tool-call JSON lines outside fenced code blocks
      cleaned = cleaned
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return true;
          try {
            const parsed = JSON.parse(trimmed) as Record<string, unknown>;
            if (
              parsed &&
              typeof parsed === 'object' &&
              (typeof parsed.tool === 'string' || typeof parsed.name === 'string') &&
              ('arguments' in parsed || 'args' in parsed || 'parameters' in parsed) &&
              Object.keys(parsed).length <= 4
            ) {
              return false;
            }
          } catch {
            return true;
          }
          return true;
        })
        .join('\n');
      return cleaned;
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
