/* Codificador PNG propio.
   Variables: nivel de compresión (0-9, zlib), filtro por fila e interlace (Adam7).
   Depende de pako (global en el navegador). */
(function (global) {
  const TABLA_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = TABLA_CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function chunkPNG(tipo, datos) {
    const salida = new Uint8Array(12 + datos.length);
    const dv = new DataView(salida.buffer);
    dv.setUint32(0, datos.length);
    for (let i = 0; i < 4; i++) salida[4 + i] = tipo.charCodeAt(i);
    salida.set(datos, 8);
    dv.setUint32(8 + datos.length, crc32(salida.subarray(4, 8 + datos.length)));
    return salida;
  }

  /* Pasadas de Adam7: [x0, y0, dx, dy] */
  const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

  const FILTROS = { ninguno: 0, sub: 1, up: 2, promedio: 3, paeth: 4 };

  function aplicarFiltro(tipo, fila, previa, bpp, dest, o) {
    const n = fila.length;
    for (let i = 0; i < n; i++) {
      const x = fila[i];
      const a = i >= bpp ? fila[i - bpp] : 0;
      const b = previa[i];
      let p;
      switch (tipo) {
        case 0: p = x; break;
        case 1: p = x - a; break;
        case 2: p = x - b; break;
        case 3: p = x - ((a + b) >> 1); break;
        default: {
          const c = i >= bpp ? previa[i - bpp] : 0;
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          p = x - ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c));
        }
      }
      dest[o + 1 + i] = p & 255;
    }
    dest[o] = tipo;
  }

  /* Elige por fila el filtro con menor suma de valores absolutos (heurística de la especificación) */
  function filtroAdaptativo(fila, previa, bpp, dest, o, temporal) {
    let mejorTipo = 0, mejorSuma = Infinity;
    for (let tipo = 0; tipo < 5; tipo++) {
      aplicarFiltro(tipo, fila, previa, bpp, temporal, 0);
      let suma = 0;
      for (let i = 1; i <= fila.length; i++) {
        const v = temporal[i];
        suma += v < 128 ? v : 256 - v;
      }
      if (suma < mejorSuma) { mejorSuma = suma; mejorTipo = tipo; }
    }
    aplicarFiltro(mejorTipo, fila, previa, bpp, dest, o);
  }

  /* opciones: { nivel: 0-9, filtro: 'ninguno'|'sub'|'up'|'promedio'|'paeth'|'adaptativo', entrelazado: bool } */
  function codificarPNG(imageData, opciones) {
    const op = Object.assign({ nivel: 0, filtro: 'ninguno', entrelazado: false }, opciones);
    const { width: w, height: h, data } = imageData;

    // sin ningún píxel transparente se guarda como RGB (más liviano)
    let tieneAlfa = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 255) { tieneAlfa = true; break; }
    }
    const canales = tieneAlfa ? 4 : 3;
    const pasadas = op.entrelazado ? ADAM7 : [[0, 0, 1, 1]];

    const bloques = [];
    let total = 0;
    for (const [x0, y0, dx, dy] of pasadas) {
      const pw = Math.ceil((w - x0) / dx);
      const ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;

      const largo = pw * canales;
      const salida = new Uint8Array((largo + 1) * ph);
      let previa = new Uint8Array(largo);
      let actual = new Uint8Array(largo);
      const temporal = new Uint8Array(largo + 1);

      for (let r = 0; r < ph; r++) {
        const y = y0 + r * dy;
        let d = 0;
        for (let c = 0; c < pw; c++) {
          const s = (y * w + x0 + c * dx) * 4;
          actual[d++] = data[s];
          actual[d++] = data[s + 1];
          actual[d++] = data[s + 2];
          if (tieneAlfa) actual[d++] = data[s + 3];
        }
        const o = r * (largo + 1);
        if (op.filtro === 'adaptativo') filtroAdaptativo(actual, previa, canales, salida, o, temporal);
        else aplicarFiltro(FILTROS[op.filtro] || 0, actual, previa, canales, salida, o);
        const t = previa; previa = actual; actual = t;
      }
      bloques.push(salida);
      total += salida.length;
    }

    const crudo = new Uint8Array(total);
    let pos = 0;
    for (const b of bloques) { crudo.set(b, pos); pos += b.length; }

    const comprimido = global.pako.deflate(crudo, { level: op.nivel });

    const ihdr = new Uint8Array(13);
    const dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w);
    dv.setUint32(4, h);
    ihdr[8] = 8;                     // profundidad de bits
    ihdr[9] = tieneAlfa ? 6 : 2;     // 6 = RGBA, 2 = RGB
    ihdr[12] = op.entrelazado ? 1 : 0;

    const firma = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    return new Blob([
      firma,
      chunkPNG('IHDR', ihdr),
      chunkPNG('IDAT', comprimido),
      chunkPNG('IEND', new Uint8Array(0))
    ], { type: 'image/png' });
  }

  /* =====================================================================
     Codificador con tipo de color y profundidad a elección (lo usa "Reducir tamaño" para que la imagen
     nueva tenga los mismos bits por píxel que la original).
     color: 0 grises, 2 RGB, 3 paleta, 4 grises+alfa, 6 RGBA; prof: 1, 2, 4, 8 o 16 bits por canal.
     ===================================================================== */
  const CANALES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

  /* Pasa n muestras (una por elemento) a los bytes de una fila PNG, de a prof bits */
  function empaquetarFila(muestras, n, prof, destino) {
    if (prof === 8) {
      for (let i = 0; i < n; i++) destino[i] = muestras[i];
    } else if (prof === 16) {
      for (let i = 0; i < n; i++) { const v = muestras[i]; destino[2 * i] = v >> 8; destino[2 * i + 1] = v & 255; }
    } else {
      destino.fill(0);
      const porByte = 8 / prof;
      for (let i = 0; i < n; i++) {
        destino[(i / porByte) | 0] |= muestras[i] << (8 - prof * ((i % porByte) + 1));
      }
    }
  }

  /* imagen: { ancho, alto, muestras, color, prof, paleta?, trns? }
     muestras: Uint8Array o Uint16Array con UNA muestra por elemento, canales intercalados (R,G,B,A,R,G,B,A...)
     paleta: Uint8Array con R,G,B por entrada (color 3); trns: alfa por entrada de la paleta (opcional) */
  function codificarPNGTipo(imagen, opciones) {
    const op = Object.assign({ nivel: 0, filtro: 'ninguno', entrelazado: false }, opciones);
    const { ancho: w, alto: h, muestras, color, prof } = imagen;
    const canales = CANALES[color];
    const bpp = Math.max(1, (canales * prof) >> 3);
    const pasadas = op.entrelazado ? ADAM7 : [[0, 0, 1, 1]];

    const bloques = [];
    let total = 0;
    for (const [x0, y0, dx, dy] of pasadas) {
      const pw = Math.ceil((w - x0) / dx);
      const ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;

      const bytesFila = Math.ceil(pw * canales * prof / 8);
      const salida = new Uint8Array((bytesFila + 1) * ph);
      let previa = new Uint8Array(bytesFila);
      let actual = new Uint8Array(bytesFila);
      const temporal = new Uint8Array(bytesFila + 1);
      const fila = new Uint16Array(pw * canales);

      for (let r = 0; r < ph; r++) {
        const y = y0 + r * dy;
        if (dx === 1) {
          fila.set(muestras.subarray(y * w * canales, (y * w + pw) * canales));
        } else {
          for (let c = 0; c < pw; c++) {
            const s = (y * w + x0 + c * dx) * canales;
            for (let k = 0; k < canales; k++) fila[c * canales + k] = muestras[s + k];
          }
        }
        empaquetarFila(fila, pw * canales, prof, actual);
        const o = r * (bytesFila + 1);
        if (op.filtro === 'adaptativo') filtroAdaptativo(actual, previa, bpp, salida, o, temporal);
        else aplicarFiltro(FILTROS[op.filtro] || 0, actual, previa, bpp, salida, o);
        const t = previa; previa = actual; actual = t;
      }
      bloques.push(salida);
      total += salida.length;
    }

    const crudo = new Uint8Array(total);
    let pos = 0;
    for (const b of bloques) { crudo.set(b, pos); pos += b.length; }
    const comprimido = global.pako.deflate(crudo, { level: op.nivel });

    const ihdr = new Uint8Array(13);
    const dv = new DataView(ihdr.buffer);
    dv.setUint32(0, w);
    dv.setUint32(4, h);
    ihdr[8] = prof;
    ihdr[9] = color;
    ihdr[12] = op.entrelazado ? 1 : 0;

    const partes = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunkPNG('IHDR', ihdr)];
    if (color === 3) {
      partes.push(chunkPNG('PLTE', imagen.paleta));
      if (imagen.trns && imagen.trns.length > 0) partes.push(chunkPNG('tRNS', imagen.trns));
    }
    partes.push(chunkPNG('IDAT', comprimido), chunkPNG('IEND', new Uint8Array(0)));
    return new Blob(partes, { type: 'image/png' });
  }

  /* Entrada de la paleta más parecida a cada píxel (se guarda en caché por color) */
  function indicesDePaleta(data, n, paleta, trns) {
    const entradas = paleta.length / 3;
    const alfaEntrada = (e) => (trns && e < trns.length ? trns[e] : 255);
    let masTransparente = 0;
    for (let e = 1; e < entradas; e++) if (alfaEntrada(e) < alfaEntrada(masTransparente)) masTransparente = e;

    const cache = new Map();
    const indices = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], a = data[i * 4 + 3];
      const clave = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      let mejor = cache.get(clave);
      if (mejor === undefined) {
        if (a === 0) {
          mejor = masTransparente;
        } else {
          let mejorDist = Infinity;
          mejor = 0;
          for (let e = 0; e < entradas; e++) {
            const dr = r - paleta[e * 3], dg = g - paleta[e * 3 + 1], db = b - paleta[e * 3 + 2], da = a - alfaEntrada(e);
            const dist = dr * dr + dg * dg + db * db + da * da;
            if (dist < mejorDist) { mejorDist = dist; mejor = e; if (dist === 0) break; }
          }
        }
        cache.set(clave, mejor);
      }
      indices[i] = mejor;
    }
    return indices;
  }

  /* pixeles: RGBA de 8 bits ({ data, width, height }), o con prof 16, las muestras ya en el orden del tipo
     tipo: { color, prof, paleta?, trns? } */
  function codificarPNGDesdePixeles(pixeles, tipo, opciones) {
    const w = pixeles.width, h = pixeles.height, n = w * h;
    let { color, prof } = tipo;

    if (prof === 16) {
      const d = pixeles.data;
      const muestras = new Uint16Array(d.buffer, d.byteOffset, d.byteLength >> 1);
      return codificarPNGTipo({ ancho: w, alto: h, muestras, color, prof }, opciones);
    }

    const data = pixeles.data;
    // si el tipo no tiene alfa pero la imagen quedó con transparencia (ej: tRNS del original), se usa la variante con alfa
    if (color === 0 || color === 2) {
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] !== 255) { color = color === 0 ? 4 : 6; prof = 8; break; }
      }
    }

    let muestras;
    if (color === 0) {
      muestras = new Uint8Array(n);
      const k = prof < 8 ? ((1 << prof) - 1) / 255 : 1;
      for (let i = 0; i < n; i++) muestras[i] = prof < 8 ? Math.round(data[i * 4] * k) : data[i * 4];
    } else if (color === 4) {
      muestras = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) { muestras[i * 2] = data[i * 4]; muestras[i * 2 + 1] = data[i * 4 + 3]; }
    } else if (color === 2) {
      muestras = new Uint8Array(n * 3);
      for (let i = 0; i < n; i++) { muestras[i * 3] = data[i * 4]; muestras[i * 3 + 1] = data[i * 4 + 1]; muestras[i * 3 + 2] = data[i * 4 + 2]; }
    } else if (color === 3) {
      muestras = indicesDePaleta(data, n, tipo.paleta, tipo.trns);
    } else {
      muestras = new Uint8Array(data.buffer, data.byteOffset, n * 4);
    }
    return codificarPNGTipo({ ancho: w, alto: h, muestras, color, prof, paleta: tipo.paleta, trns: tipo.trns }, opciones);
  }

  global.codificarPNG = codificarPNG;
  global.codificarPNGDesdePixeles = codificarPNGDesdePixeles;
  global.ADAM7 = ADAM7;
})(typeof window !== 'undefined' ? window : globalThis);
