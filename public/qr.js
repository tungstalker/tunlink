// ISO/IEC 18004 QR Code SVG generator (Byte Mode, EC Level L, Versions 1..20, Auto Best Mask 0..7)
(function (global) {
  const EC_CODEWORDS_L = [
    0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18,
    20, 24, 26, 30, 22, 24, 28, 30, 28, 28
  ];
  const NUM_BLOCKS_L = [
    0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4,
    4, 4, 4, 4, 6, 6, 6, 6, 7, 8
  ];
  const TOTAL_CODEWORDS = [
    0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346,
    404, 466, 532, 581, 655, 733, 815, 901, 991, 1085
  ];
  const ALIGN_POS = [
    [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
    [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70],
    [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]
  ];
  const MAX_VERSION = 20;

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

  function maskBit(maskId, r, c) {
    switch (maskId) {
      case 0: return ((r + c) & 1) === 0;
      case 1: return (r & 1) === 0;
      case 2: return (c % 3) === 0;
      case 3: return ((r + c) % 3) === 0;
      case 4: return (((r >> 1) + Math.floor(c / 3)) & 1) === 0;
      case 5: return ((r * c) & 1) + ((r * c) % 3) === 0;
      case 6: return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0;
      case 7: return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0;
      default: return false;
    }
  }

  const FMT_COORDS_1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];

  function writeFormatBits(grid, size, maskId) {
    // EC=L (01) + 3-bit maskId
    const fmtData = (0b01 << 3) | (maskId & 7);
    let rem = fmtData;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const fmtBits = ((fmtData << 10) | rem) ^ 0x5412;

    for (let i = 0; i < 15; i++) {
      const bit = (fmtBits >> (14 - i)) & 1;
      grid[FMT_COORDS_1[i][0]][FMT_COORDS_1[i][1]] = bit;
      if (i < 7) grid[size - 1 - i][8] = bit;
      else grid[8][size - 15 + i] = bit;
    }
    grid[size - 8][8] = 1; // Mandatory dark module
  }

  function evaluatePenalty(grid, size) {
    let penalty = 0;

    // Rule 1: adjacent modules in row/col in same color (5+ -> 3 + extra)
    for (let r = 0; r < size; r++) {
      let runColor = grid[r][0], runLen = 1;
      for (let c = 1; c < size; c++) {
        if (grid[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = grid[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runColor = grid[0][c], runLen = 1;
      for (let r = 1; r < size; r++) {
        if (grid[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = grid[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // Rule 2: 2x2 blocks of same color
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 3: finder-like 1:1:3:1:1 ratio with 4 light modules on either side
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        const row = grid[r];
        if (
          (row[c] && !row[c + 1] && row[c + 2] && row[c + 3] && row[c + 4] && !row[c + 5] && row[c + 6] && !row[c + 7] && !row[c + 8] && !row[c + 9] && !row[c + 10]) ||
          (!row[c] && !row[c + 1] && !row[c + 2] && !row[c + 3] && row[c + 4] && !row[c + 5] && row[c + 6] && row[c + 7] && row[c + 8] && !row[c + 9] && row[c + 10])
        ) {
          penalty += 40;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      for (let r = 0; r <= size - 11; r++) {
        if (
          (grid[r][c] && !grid[r + 1][c] && grid[r + 2][c] && grid[r + 3][c] && grid[r + 4][c] && !grid[r + 5][c] && grid[r + 6][c] && !grid[r + 7][c] && !grid[r + 8][c] && !grid[r + 9][c] && !grid[r + 10][c]) ||
          (!grid[r][c] && !grid[r + 1][c] && !grid[r + 2][c] && !grid[r + 3][c] && grid[r + 4][c] && !grid[r + 5][c] && grid[r + 6][c] && grid[r + 7][c] && grid[r + 8][c] && !grid[r + 9][c] && grid[r + 10][c])
        ) {
          penalty += 40;
        }
      }
    }

    // Rule 4: dark/light balance
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += grid[r][c];
    }
    const total = size * size;
    const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
    penalty += k * 10;

    return penalty;
  }

  function makeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let version = 1;
    while (version <= MAX_VERSION) {
      const total = TOTAL_CODEWORDS[version];
      const ecTotal = EC_CODEWORDS_L[version] * NUM_BLOCKS_L[version];
      const dataCap = total - ecTotal;
      const headerBits = 4 + (version < 10 ? 8 : 16);
      if (Math.ceil((headerBits + bytes.length * 8) / 8) <= dataCap) break;
      version++;
    }
    if (version > MAX_VERSION) throw new Error('QR payload too long');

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
    const baseMod = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (r, c, val) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        baseMod[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    // Finder patterns + separators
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

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns (skip ONLY the 3 corners overlapping finders — NEVER skip timing strip overlaps!)
    const aligns = ALIGN_POS[version];
    const lastAlignIdx = aligns.length - 1;
    for (let i = 0; i < aligns.length; i++) {
      for (let j = 0; j < aligns.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === lastAlignIdx) || (i === lastAlignIdx && j === 0)) {
          continue;
        }
        const r = aligns[i], c = aligns[j];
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

    // Version info for version >= 7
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

    // Place unmasked data bits into baseMod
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
            baseMod[r][c] = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          }
        }
      }
      upward = !upward;
    }

    // Evaluate all 8 standard masks and pick the lowest-penalty one for crisp camera scanning
    let bestMod = null;
    let bestPenalty = Infinity;
    for (let maskId = 0; maskId < 8; maskId++) {
      const candidate = Array.from({ length: size }, (_, r) => {
        const row = new Uint8Array(size);
        for (let c = 0; c < size; c++) {
          row[c] = isFunc[r][c] ? baseMod[r][c] : (baseMod[r][c] ^ (maskBit(maskId, r, c) ? 1 : 0));
        }
        return row;
      });
      writeFormatBits(candidate, size, maskId);
      const pen = evaluatePenalty(candidate, size);
      if (pen < bestPenalty) {
        bestPenalty = pen;
        bestMod = candidate;
      }
    }

    return { size, mod: bestMod };
  }

  global.TunLinkQR = {
    toSvg(text, px = 220) {
      const { size, mod } = makeQrMatrix(text);
      const quiet = 4; // ISO 18004 standard 4-module quiet zone
      const dim = size + quiet * 2;
      let paths = '';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (mod[r][c]) {
            paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff" rx="2"/><path d="${paths}" fill="#000000"/></svg>`;
    }
  };
})(window);
