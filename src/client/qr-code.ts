const QR_SIZE = 29;
const QR_DATA_CODEWORDS = 55;
const QR_ECC_CODEWORDS = 15;

function multiplyGalois(a: number, b: number): number {
  let product = 0;
  for (let i = 7; i >= 0; i -= 1) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((b >>> i) & 1) * a;
  }
  return product & 0xff;
}

function reedSolomonGenerator(degree: number): number[] {
  let result = [1];
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(result.length + 1).fill(0);
    for (let j = 0; j < result.length; j += 1) {
      next[j] = (next[j] ?? 0) ^ (result[j] ?? 0);
      next[j + 1] = (next[j + 1] ?? 0) ^ multiplyGalois(result[j] ?? 0, root);
    }
    result = next;
    root = multiplyGalois(root, 2);
  }
  return result;
}

function reedSolomonRemainder(data: readonly number[], degree: number): number[] {
  const generator = reedSolomonGenerator(degree);
  const remainder = [...data, ...new Array<number>(degree).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = remainder[i] ?? 0;
    if (factor === 0) continue;
    for (let j = 0; j < generator.length; j += 1) {
      remainder[i + j] = (remainder[i + j] ?? 0) ^ multiplyGalois(generator[j] ?? 0, factor);
    }
  }
  return remainder.slice(data.length);
}

function encodeQrData(value: string): number[] {
  const bytes = [...new TextEncoder().encode(value)];
  if (bytes.length > 53) throw new Error("Ссылка профиля слишком длинная для QR-кода.");
  const bits: number[] = [];
  const appendBits = (number: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((number >>> i) & 1);
  };
  appendBits(0b0100, 4);
  appendBits(bytes.length, 8);
  for (const byte of bytes) appendBits(byte, 8);
  for (let i = 0; i < Math.min(4, QR_DATA_CODEWORDS * 8 - bits.length); i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let codeword = 0;
    for (let j = 0; j < 8; j += 1) codeword = (codeword << 1) | (bits[i + j] ?? 0);
    data.push(codeword);
  }
  for (let pad = 0; data.length < QR_DATA_CODEWORDS; pad += 1) {
    data.push(pad % 2 === 0 ? 0xec : 0x11);
  }
  return [...data, ...reedSolomonRemainder(data, QR_ECC_CODEWORDS)];
}

function maskApplies(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return (x * y) % 2 + (x * y) % 3 === 0;
    case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0;
    default: return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
  }
}

function formatInformation(mask: number): number {
  const data = (0b01 << 3) | mask;
  let remainder = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if (((remainder >>> bit) & 1) !== 0) remainder ^= 0x537 << (bit - 10);
  }
  return ((data << 10) | remainder) ^ 0x5412;
}

function matrixPenalty(matrix: readonly (readonly boolean[])[]): number {
  const size = matrix.length;
  let penalty = 0;
  const scoreLine = (line: readonly boolean[]): void => {
    let runColor = line[0] ?? false;
    let runLength = 1;
    for (let i = 1; i < line.length; i += 1) {
      if (line[i] === runColor) runLength += 1;
      else {
        if (runLength >= 5) penalty += 3 + runLength - 5;
        runColor = line[i] ?? false;
        runLength = 1;
      }
    }
    if (runLength >= 5) penalty += 3 + runLength - 5;
    const pattern = [true, false, true, true, true, false, true];
    for (let i = 0; i <= line.length - pattern.length; i += 1) {
      if (!pattern.every((value, offset) => line[i + offset] === value)) continue;
      const before = i >= 4 && line.slice(i - 4, i).every((value) => !value);
      const after = i + 11 <= line.length &&
        line.slice(i + 7, i + 11).every((value) => !value);
      if (before || after) penalty += 40;
    }
  };
  for (let y = 0; y < size; y += 1) {
    scoreLine(matrix[y] ?? []);
    scoreLine(matrix.map((row) => row[y] ?? false));
  }
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const color = matrix[y]?.[x] ?? false;
      if (matrix[y]?.[x + 1] === color &&
          matrix[y + 1]?.[x] === color &&
          matrix[y + 1]?.[x + 1] === color) penalty += 3;
    }
  }
  const darkCount = matrix.reduce((count, row) => count + row.filter(Boolean).length, 0);
  penalty += Math.floor(Math.abs((darkCount * 100) / (size * size) - 50) / 5) * 10;
  return penalty;
}

/** Creates an offline QR code, so contact IDs are never sent to a QR service. */
export function generateQrMatrix(value: string): boolean[][] {
  const codewords = encodeQrData(value);
  const fixed = Array.from({ length: QR_SIZE }, () => new Array<boolean>(QR_SIZE).fill(false));
  const base = Array.from({ length: QR_SIZE }, () => new Array<boolean>(QR_SIZE).fill(false));
  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= QR_SIZE || y >= QR_SIZE) return;
    base[y]![x] = dark;
    fixed[y]![x] = true;
  };
  const drawFinder = (centerX: number, centerY: number): void => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(centerX + dx, centerY + dy, distance !== 2 && distance !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(QR_SIZE - 4, 3);
  drawFinder(3, QR_SIZE - 4);
  for (let i = 8; i < QR_SIZE - 8; i += 1) {
    setFunction(i, 6, i % 2 === 0);
    setFunction(6, i, i % 2 === 0);
  }
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      setFunction(22 + dx, 22 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  for (let i = 0; i < 15; i += 1) {
    if (i < 6) setFunction(8, i, false);
    else if (i < 8) setFunction(8, i + 1, false);
    else setFunction(8, QR_SIZE - 15 + i, false);
    if (i < 8) setFunction(QR_SIZE - i - 1, 8, false);
    else if (i < 9) setFunction(7, 8, false);
    else setFunction(15 - i - 1, 8, false);
  }
  setFunction(8, QR_SIZE - 8, true);
  const dataBits: number[] = [];
  for (const codeword of codewords) {
    for (let bit = 7; bit >= 0; bit -= 1) dataBits.push((codeword >>> bit) & 1);
  }

  let bestMatrix: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const matrix = base.map((row) => [...row]);
    let bitIndex = 0;
    let upward = true;
    for (let right = QR_SIZE - 1; right >= 1; right -= 2) {
      if (right === 6) right -= 1;
      for (let vertical = 0; vertical < QR_SIZE; vertical += 1) {
        const y = upward ? QR_SIZE - 1 - vertical : vertical;
        for (let offset = 0; offset < 2; offset += 1) {
          const x = right - offset;
          if (fixed[y]?.[x]) continue;
          let dark = (dataBits[bitIndex++] ?? 0) !== 0;
          if (maskApplies(mask, x, y)) dark = !dark;
          matrix[y]![x] = dark;
        }
      }
      upward = !upward;
    }
    const bits = formatInformation(mask);
    for (let i = 0; i < 15; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      if (i < 6) matrix[i]![8] = dark;
      else if (i < 8) matrix[i + 1]![8] = dark;
      else matrix[QR_SIZE - 15 + i]![8] = dark;
      if (i < 8) matrix[8]![QR_SIZE - i - 1] = dark;
      else if (i < 9) matrix[8]![7] = dark;
      else matrix[8]![15 - i - 1] = dark;
    }
    matrix[QR_SIZE - 8]![8] = true;
    const penalty = matrixPenalty(matrix);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMatrix = matrix;
    }
  }
  if (!bestMatrix) throw new Error("Не удалось построить QR-код.");
  return bestMatrix;
}

export function renderQrCodeSvg(value: string): string {
  const matrix = generateQrMatrix(value);
  const quietZone = 4;
  const viewSize = QR_SIZE + quietZone * 2;
  const path: string[] = [];
  for (let y = 0; y < QR_SIZE; y += 1) {
    for (let x = 0; x < QR_SIZE; x += 1) {
      if (matrix[y]?.[x]) path.push("M" + (x + quietZone) + " " + (y + quietZone) + "h1v1h-1z");
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + viewSize + " " + viewSize +
    '" role="img" aria-label="QR-код профиля SKY" shape-rendering="crispEdges">' +
    '<rect width="100%" height="100%" fill="#ffffff"/>' +
    '<path d="' + path.join("") + '" fill="#173f58"/></svg>';
}
