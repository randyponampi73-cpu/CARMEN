import zlib from 'node:zlib';

export interface PdfExtractResult {
  text: string;
  pageCountEstimate: number;
  isLikelyScanned: boolean;
}

const DEFAULT_MAX_CHARS = 12_000;

function unescapePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\b/g, '\b')
    .replace(/\\f/g, '\f')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextFromPdfContentStream(content: string): string[] {
  const chunks: string[] = [];
  const btBlocks = content.match(/BT[\s\S]*?ET/g) || [];
  for (const block of btBlocks) {
    // Handle (string) Tj
    const tjRe = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
    let m: RegExpExecArray | null;
    while ((m = tjRe.exec(block)) !== null) {
      const s = unescapePdfLiteral(m[1]).trim();
      if (s) chunks.push(s);
    }
    // Handle [(str) -120 (str2)] TJ
    const tjArrRe = /\[((?:\\.|[^\]])*)\]\s*TJ/g;
    while ((m = tjArrRe.exec(block)) !== null) {
      const inner = m[1];
      const partRe = /\(((?:\\.|[^\\)])*)\)/g;
      const parts: string[] = [];
      let pm: RegExpExecArray | null;
      while ((pm = partRe.exec(inner)) !== null) {
        parts.push(unescapePdfLiteral(pm[1]));
      }
      const joined = parts.join('').trim();
      if (joined) chunks.push(joined);
    }
  }
  return chunks;
}

/**
 * Zero-dependency best-effort PDF text extractor supporting uncompressed and FlateDecode streams.
 */
export function extractPdfText(buffer: Buffer, maxChars = DEFAULT_MAX_CHARS): PdfExtractResult {
  const latin = buffer.toString('latin1');
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCountEstimate = pageMatches ? pageMatches.length : 1;

  const collected: string[] = [];
  let cursor = 0;
  let totalLen = 0;

  while (cursor < buffer.length && totalLen < maxChars * 2) {
    const streamIdx = latin.indexOf('stream', cursor);
    if (streamIdx === -1) break;

    const headerStart = Math.max(0, streamIdx - 256);
    const headerSlice = latin.slice(headerStart, streamIdx);
    const isFlate = /\/FlateDecode\b/.test(headerSlice);

    let dataStart = streamIdx + 'stream'.length;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;

    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    const rawSlice = buffer.subarray(dataStart, endIdx);
    cursor = endIdx + 'endstream'.length;

    let decoded: string;
    if (isFlate) {
      try {
        decoded = zlib.inflateSync(rawSlice.subarray(0, Math.min(rawSlice.length, 2 * 1024 * 1024))).toString('latin1');
      } catch {
        continue;
      }
    } else {
      decoded = rawSlice.toString('latin1');
    }

    if (!decoded.includes('BT')) continue;
    const pieces = extractTextFromPdfContentStream(decoded);
    for (const p of pieces) {
      if (!/[A-Za-z0-9]/.test(p)) continue;
      collected.push(p);
      totalLen += p.length + 1;
      if (totalLen >= maxChars * 2) break;
    }
  }

  const normalized = collected.join(' ').replace(/\s+/g, ' ').trim();
  const text = normalized.length > maxChars ? `${normalized.slice(0, maxChars)}\n... [dipotong]` : normalized;
  return {
    text,
    pageCountEstimate,
    isLikelyScanned: text.length < 24,
  };
}
