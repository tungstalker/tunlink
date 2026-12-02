// Lightweight zero-dependency QR Code SVG generator (ISO 18004 Byte Mode, Error Correction L, Versions 1..15)
(function (global) {
  const EC_CODEWORDS_L = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22];
  const NUM_BLOCKS_L = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6];
  const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581, 655];
  const ALIGN_POS = [
    [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
    [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]
  ];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const out = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ out[0];
      out.copyWithin(0, 1);
      out[ecLen - 1] = 0;
      for (let j = 0; j < ecLen; j++) {
        out[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return out;
  }

  function makeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let version = 1;
    while (version <= 15) {
      const total = TOTAL_CODEWORDS[version];
      const ecTotal = EC_CODEWORDS_L[version] * NUM_BLOCKS_L[version];
      const dataCap = total - ecTotal;
      const headerBits = 4 + (version < 10 ? 8 : 16);
      if (Math.ceil((headerBits + bytes.length * 8) / 8) <= dataCap) break;
      version++;
    }
    if (version > 15) throw new Error('QR payload too long');

    const totalCw = TOTAL_CODEWORDS[version];
    const ecPerBlock = EC_CODEWORDS_L[version];
    const numBlocks = NUM_BLOCKS_L[version];
    const dataCwTotal = totalCw - ecPerBlock * numBlocks;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, version < 10 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = dataCwTotal * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const dataCws = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      dataCws.push(v);
    }
    const padBytes = [0xec, 0x11];
    for (let i = 0; dataCws.length < dataCwTotal; i++) dataCws.push(padBytes[i & 1]);

    const shortLen = Math.floor(dataCwTotal / numBlocks);
    const longBlocks = dataCwTotal % numBlocks;
    const shortBlocks = numBlocks - longBlocks;
    const blocks = [];
    const ecBlocks = [];
    let pos = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = shortLen + (b >= shortBlocks ? 1 : 0);
      const slice = dataCws.slice(pos, pos + len);
      pos += len;
      blocks.push(slice);
      ecBlocks.push(rsEncode(slice, ecPerBlock));
    }

    const finalCws = [];
    const maxBlockLen = shortLen + (longBlocks > 0 ? 1 : 0);
    for (let i = 0; i < maxBlockLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        if (i < blocks[b].length) finalCws.push(blocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < numBlocks; b++) finalCws.push(ecBlocks[b][i]);
    }

    const size = version * 4 + 17;
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (r, c, val) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        mod[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    const drawFinder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const d = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          setFunc(tr + dr, tc + dc, d !== 2 && d !== 4);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    const aligns = ALIGN_POS[version];
    for (let i = 0; i < aligns.length; i++) {
      for (let j = 0; j < aligns.length; j++) {
        const r = aligns[i], c = aligns[j];
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // Reserve format info + dark module
    for (let i = 0; i <= 8; i++) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }
    for (let i = size - 8; i < size; i++) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
    setFunc(size - 8, 8, 1);

    // Version info for >= 7
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      const vBits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // Place data bits with mask 0 ((r + c) % 2 === 0)
    const allBits = [];
    for (const cw of finalCws) {
      for (let i = 7; i >= 0; i--) allBits.push((cw >> i) & 1);
    }
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
            mod[r][c] = bit ^ (((r + c) % 2 === 0) ? 1 : 0);
          }
        }
      }
      upward = !upward;
    }

    // Format info for EC=L (01) and Mask=0 (000) -> data=0b01000
    const fmtData = 0b01000;
    let rem = fmtData;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const fmtBits = ((fmtData << 10) | rem) ^ 0x5412;
    const fmtCoords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (fmtBits >> (14 - i)) & 1;
      mod[fmtCoords1[i][0]][fmtCoords1[i][1]] = bit;
      if (i < 8) mod[size - 1 - i][8] = bit;
      else mod[8][size - 15 + i] = bit;
    }

    return { size, mod };
  }

  global.TunLinkQR = {
    toSvg(text, px = 220) {
      const { size, mod } = makeQrMatrix(text);
      const quiet = 3;
      const dim = size + quiet * 2;
      let paths = '';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (mod[r][c]) {
            paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff" rx="2"/><path d="${paths}" fill="#0f172a"/></svg>`;
    }
  };
})(window);
