/* Tarjeta "Reducir tamaño" (por lotes).
   1) Se eligen muchas imágenes (sin límite): se lee el tamaño de cada una desde su cabecera.
   2) Se muestra la calidad (lado más largo en píxeles) de la mayor y las calidades típicas menores.
   3) Al reducir: la imagen cuyo lado más largo es MAYOR que la calidad elegida se achica; las que ya
      son iguales o menores NO se tocan (van al .zip tal cual). Las achicadas se guardan en el mismo
      formato y con los mismos ajustes de compresión que detecta js/analisis.js.
   4) El resultado se entrega en .zip (de hasta 1 GB cada uno), igual que las otras tarjetas.
   Usa de js/fn.js: cargarImagen, descargarArchivo, codecsListos, crearPool, cerrarPool, crearTrabajador,
   MAX_INTENTOS, LIMITE_PARTE, formatoTamano, nombreUnico, leerMaximoWorkers, chkRapido, chkBloquear,
   sincronizarMaxWorkers y conversionesActivas; de js/codificar.js: codificarPixeles.
   Va dentro de una función para no pisar nombres globales. Cada reducción usa sus PROPIOS canvas. */
(function () {
  const FORMATO_POR_ID = { jpeg: 'jpg', png: 'png', webp: 'webp' };

  /* Calidades típicas: [lado más largo en píxeles, nombre], de mayor a menor */
  const CALIDADES = [
    [7680, '8K'], [5120, '5K'], [3840, '4K'], [2560, '2K'], [1920, 'Full HD'], [1280, 'HD 720p'],
    [1024, '1K'], [854, '480p'], [640, '360p'], [426, '240p'], [256, '144p']
  ];

  const input = document.querySelector('#input_reducir');
  const contador = document.querySelector('#contador_reducir');
  const estado = document.querySelector('#estado_reducir');
  const zonaCalidades = document.querySelector('#zona_calidades_reducir');
  const cajaCalidades = document.querySelector('#calidades_reducir');
  const resumen = document.querySelector('#resumen_reducir');
  const btn = document.querySelector('#btn_reducir');
  const lista = document.querySelector('#lista_reducir');
  const btnReintentar = document.querySelector('#btn_reintentar_reducir');

  let items = [];               // imágenes leídas: { file, largo, formatoId, soportado }
  let ocupado = false;
  let partes = [];              // un .zip (hasta 1 GB) por elemento
  let fallidas = [];            // items que siguen fallando tras todos los reintentos
  let usadosGlobal = new Set(); // nombres ya usados: únicos entre TODOS los zips
  let pxUsado = 0;

  const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

  /* =====================================================================
     1) Leer el tamaño de cada imagen (solo la cabecera, sin decodificarla)
     ===================================================================== */
  const u16le = (b, o) => b[o] | (b[o + 1] << 8);
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

  /* Devuelve { formatoId, ancho, alto, animado }, { formatoId, incompleto: true } si faltan bytes,
     o null si no es JPG/PNG/WebP */
  function leerCabecera(b) {
    if (b.length >= 12 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
      let i = 2;
      while (i + 4 <= b.length) {
        if (b[i] !== 0xFF) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xFF) { i++; continue; }
        if (m === 0x00 || m === 0x01 || (m >= 0xD0 && m <= 0xD8)) { i += 2; continue; }
        if (m === 0xD9) break;
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
          if (i + 10 > b.length) break;
          const alto = (b[i + 5] << 8) | b[i + 6], ancho = (b[i + 7] << 8) | b[i + 8];
          return ancho && alto
            ? { formatoId: 'jpeg', ancho, alto, animado: false, componentes: b[i + 9] }
            : { formatoId: 'jpeg', incompleto: true };
        }
        i += 2 + ((b[i + 2] << 8) | b[i + 3]);
      }
      return { formatoId: 'jpeg', incompleto: true };
    }
    if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') {
      const ancho = u32be(b, 16), alto = u32be(b, 20);
      let o = 8, animado = false, llegoAIdat = false;
      while (o + 12 <= b.length) {
        const tipo = ascii(b, o + 4, 4);
        if (tipo === 'acTL') animado = true;
        if (tipo === 'IDAT') { llegoAIdat = true; break; }
        o += 12 + u32be(b, o);
      }
      return llegoAIdat && ancho && alto
        ? { formatoId: 'png', ancho, alto, animado, prof: b[24], color: b[25], entrelazado: b[28] }
        : { formatoId: 'png', incompleto: true };
    }
    if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
      const trozo = ascii(b, 12, 4);
      if (trozo === 'VP8X') {
        return {
          formatoId: 'webp', animado: !!(b[20] & 2),
          ancho: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), alto: 1 + (b[27] | (b[28] << 8) | (b[29] << 16))
        };
      }
      if (trozo === 'VP8 ') return { formatoId: 'webp', animado: false, ancho: u16le(b, 26) & 0x3FFF, alto: u16le(b, 28) & 0x3FFF };
      if (trozo === 'VP8L') {
        const v = u32le(b, 21);
        return { formatoId: 'webp', animado: false, ancho: (v & 0x3FFF) + 1, alto: ((v >>> 14) & 0x3FFF) + 1 };
      }
    }
    return null;
  }

  async function dimensionesConNavegador(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await cargarImagen(url);
      return { ancho: img.naturalWidth || img.width, alto: img.naturalHeight || img.height };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /* Devuelve { file, largo, formatoId, soportado } (largo = lado más largo en píxeles) */
  async function leerImagen(file) {
    let bytes = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
    let cab = leerCabecera(bytes);
    if (cab && cab.incompleto && file.size > bytes.length) {
      bytes = new Uint8Array(await file.arrayBuffer()); // cabecera más larga de lo normal: se lee entera
      cab = leerCabecera(bytes);
    }
    if (cab && !cab.incompleto) {
      return { file, largo: Math.max(cab.ancho, cab.alto), formatoId: cab.formatoId, soportado: !cab.animado };
    }
    // otro formato (GIF, BMP, AVIF, ICO...) o cabecera rara: el tamaño se lo pedimos al navegador
    const dim = await dimensionesConNavegador(file);
    if (!dim.ancho || !dim.alto) throw new Error('No se pudo leer el tamaño');
    return { file, largo: Math.max(dim.ancho, dim.alto), formatoId: cab ? cab.formatoId : null, soportado: false };
  }

  /* =====================================================================
     2) Calidades (pastillas como en VideoDL)
     ===================================================================== */
  function nombreCalidad(px) {
    const c = CALIDADES.find(([v]) => v <= px);
    if (!c) return '';
    return c[0] === px ? c[1] : `≈ ${c[1]}`;
  }

  function maximo() {
    return items.reduce((m, it) => Math.max(m, it.largo), 0);
  }

  function crearPastilla(px, texto, marcada) {
    const etiqueta = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'calidad_reducir';
    radio.value = String(px);
    radio.checked = !!marcada;
    const span = document.createElement('span');
    span.textContent = texto;
    etiqueta.append(radio, span);
    return etiqueta;
  }

  function mostrarCalidades() {
    const max = maximo();
    const opciones = [{ px: max, esMax: true }, ...CALIDADES.filter(([v]) => v < max).map(([v, n]) => ({ px: v, nombre: n }))];
    const pastillas = opciones.map((o, i) => {
      const nombreMax = nombreCalidad(max);
      let texto;
      if (o.esMax) {
        texto = `Mayor encontrada${nombreMax ? ': ' + nombreMax : ''} · ${o.px} px`;
      } else {
        const aReducir = items.filter(it => it.largo > o.px).length;
        texto = `${o.nombre} · ${o.px} px · se reducen ${aReducir}`;
      }
      // por defecto, la primera calidad menor a la mayor (si no hay ninguna, la mayor)
      return crearPastilla(o.px, texto, i === (opciones.length > 1 ? 1 : 0));
    });
    cajaCalidades.replaceChildren(...pastillas);
    zonaCalidades.hidden = false;
    actualizarResumen();
  }

  function pxElegido() {
    const marcada = cajaCalidades.querySelector('input:checked');
    return marcada ? parseInt(marcada.value, 10) : 0;
  }

  function actualizarResumen() {
    const px = pxElegido();
    const max = maximo();
    const aReducir = items.filter(it => it.largo > px && it.soportado).length;
    const omitidas = items.filter(it => it.largo > px && !it.soportado).length;
    const sinCambios = items.length - aReducir - omitidas;
    let texto = `Mayor calidad: ${max} px (el lado más largo). Con ${px} px: se reducen ${aReducir}, quedan sin cambios ${sinCambios}`;
    if (omitidas > 0) texto += `, ${omitidas} no se pueden reducir (formato no compatible o animadas) y se omiten`;
    resumen.textContent = texto + '.';
    btn.disabled = ocupado || items.length === 0;
  }
  cajaCalidades.addEventListener('change', actualizarResumen);

  /* =====================================================================
     3) Reducir una imagen manteniendo formato y ajustes
     ===================================================================== */
  /* Paleta (PLTE) y transparencias (tRNS) de un PNG indexado: se conservan tal cual */
  function leerPaletaPNG(b) {
    let paleta = null;
    let trns = null;
    let o = 8;
    while (o + 12 <= b.length) {
      const len = u32be(b, o);
      const tipo = ascii(b, o + 4, 4);
      if (tipo === 'PLTE') paleta = b.slice(o + 8, o + 8 + len);
      else if (tipo === 'tRNS') trns = b.slice(o + 8, o + 8 + len);
      else if (tipo === 'IDAT' || tipo === 'IEND') break; // PLTE y tRNS siempre van antes de los datos
      o += 12 + len;
    }
    return { paleta, trns };
  }

  /* Las opciones salen del análisis de la propia imagen y de su cabecera, así queda todo igual:
     formato, calidad, submuestreo, progresivo, nivel/filtro/entrelazado, tipo de color y bits por canal */
  function opcionesDesdeValores(formato, v, cab, bytes) {
    v = v || {};
    cab = cab || {};
    const num = (x, porDefecto) => (Number.isFinite(x) ? x : porDefecto);

    if (formato === 'jpg') {
      // el codificador solo sabe 4:4:4 y 4:2:0; cualquier otro submuestreo se guarda como 4:2:0
      const sub = v.subsampling === '444' ? '444' : '420';
      return {
        quality: num(v.quality, 100), subsampling: sub, progressive: !!v.progressive, optimize: !!v.optimize,
        gris: cab.componentes === 1 // si la original es en escala de grises, la nueva también (1 componente)
      };
    }
    if (formato === 'png') {
      const op = { nivel: num(v.nivel, 0), filtro: v.filtro || 'ninguno', entrelazado: !!v.entrelazado };
      if (Number.isFinite(cab.color) && Number.isFinite(cab.prof)) {
        const tipo = { color: cab.color, prof: cab.prof };
        if (cab.color === 3) {
          const { paleta, trns } = leerPaletaPNG(bytes);
          if (paleta && paleta.length >= 3) { tipo.paleta = paleta; tipo.trns = trns; }
          else { tipo.color = 2; tipo.prof = 8; } // paleta ilegible: RGB
        }
        op.png = tipo; // mismos bits por píxel que la original
      }
      return op;
    }
    // webp: method y pass no quedan guardados en el archivo, se usan los de la tarjeta WebP
    return {
      lossless: v.lossless !== false,
      quality: num(v.quality, 100),
      method: 4,
      alpha_quality: num(v.alpha_quality, 100),
      pass: 1,
      sns_strength: num(v.sns_strength, 50)
    };
  }

  /* Ancho y alto nuevos con la MISMA relación de aspecto de la original. El lado más largo no supera "px";
     se busca (hasta 0,5 % por debajo) el par de números enteros cuya proporción coincida exacta o, si no
     existe, la que más se acerque. Ej: 3000×2000 (3:2) a 1280 -> 1278×852 (exacto) y no 1280×853. */
  function calcularDimensiones(ancho, alto, px) {
    const horizontal = ancho >= alto;
    const largo = horizontal ? ancho : alto;
    const corto = horizontal ? alto : ancho;
    const minimo = Math.max(1, px - Math.max(2, Math.ceil(px * 0.005)));
    let mejor = null;
    for (let L = px; L >= minimo; L--) {
      const S = Math.max(1, Math.round(L * corto / largo));
      const error = Math.abs(L * corto - S * largo) / (S * largo); // 0 = proporción exacta
      if (mejor === null || error < mejor.error) mejor = { L, S, error };
      if (error === 0) break;
    }
    return horizontal ? { ancho: mejor.L, alto: mejor.S } : { ancho: mejor.S, alto: mejor.L };
  }

  /* ---------- PNG de 16 bits: el navegador solo entrega 8, así que se decodifica y reduce a mano ---------- */
  function desfiltrar(tipo, fila, previa, bpp) {
    for (let i = 0; i < fila.length; i++) {
      const a = i >= bpp ? fila[i - bpp] : 0;
      const b = previa[i];
      const c = i >= bpp ? previa[i - bpp] : 0;
      let p;
      switch (tipo) {
        case 0: p = 0; break;
        case 1: p = a; break;
        case 2: p = b; break;
        case 3: p = (a + b) >> 1; break;
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          p = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
          break;
        }
        default: throw new Error('Filtro PNG inválido');
      }
      fila[i] = (fila[i] + p) & 255;
    }
  }

  function decodificarPNG16(b) {
    let o = 8;
    let ihdr = null;
    const trozos = [];
    while (o + 12 <= b.length) {
      const len = u32be(b, o);
      const tipo = ascii(b, o + 4, 4);
      const d = o + 8;
      if (tipo === 'IHDR') ihdr = { ancho: u32be(b, d), alto: u32be(b, d + 4), prof: b[d + 8], color: b[d + 9], entrelazado: b[d + 12] };
      else if (tipo === 'IDAT') trozos.push(b.subarray(d, d + len));
      else if (tipo === 'IEND') break;
      o += 12 + len;
    }
    const canales = ihdr && { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.color];
    if (!ihdr || !trozos.length || !canales || ihdr.prof !== 16) throw new Error('PNG de 16 bits no reconocido');

    const unido = new Uint8Array(trozos.reduce((s, t) => s + t.length, 0));
    let pos = 0;
    trozos.forEach((t) => { unido.set(t, pos); pos += t.length; });
    const crudo = pako.inflate(unido);

    const { ancho: w, alto: h } = ihdr;
    const bpp = canales * 2;
    const muestras = new Uint16Array(w * h * canales);
    const pasadas = ihdr.entrelazado ? ADAM7 : [[0, 0, 1, 1]];
    pos = 0;
    for (const [x0, y0, dx, dy] of pasadas) {
      const pw = Math.ceil((w - x0) / dx);
      const ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const bytesFila = pw * bpp;
      let previa = new Uint8Array(bytesFila);
      for (let r = 0; r < ph; r++) {
        const tipoFiltro = crudo[pos];
        const actual = crudo.slice(pos + 1, pos + 1 + bytesFila);
        pos += 1 + bytesFila;
        desfiltrar(tipoFiltro, actual, previa, bpp);
        const y = y0 + r * dy;
        for (let c = 0; c < pw; c++) {
          const dst = (y * w + x0 + c * dx) * canales;
          for (let k = 0; k < canales; k++) muestras[dst + k] = (actual[(c * canales + k) * 2] << 8) | actual[(c * canales + k) * 2 + 1];
        }
        previa = actual;
      }
    }
    return { ancho: w, alto: h, canales, muestras };
  }

  /* Reducción por promedio de área (cada píxel nuevo promedia exactamente el rectángulo que cubre), en dos pasadas.
     Con canal alfa el color se pondera por la transparencia para no "manchar" los bordes. */
  function remuestrear16(src, sw, sh, ch, dw, dh) {
    const alfa = ch === 2 ? 1 : (ch === 4 ? 3 : -1);
    const rx = sw / dw;
    const ry = sh / dh;
    const acc = new Float64Array(4);

    const tmp = new Float32Array(sh * dw * ch);
    for (let y = 0; y < sh; y++) {
      const fila = y * sw * ch;
      for (let x = 0; x < dw; x++) {
        const a = x * rx, b = a + rx;
        acc.fill(0);
        let suma = 0;
        for (let i = Math.floor(a), fin = Math.min(sw, Math.ceil(b)); i < fin; i++) {
          const w = Math.min(i + 1, b) - Math.max(i, a);
          suma += w;
          const o = fila + i * ch;
          const av = alfa >= 0 ? src[o + alfa] / 65535 : 1;
          for (let k = 0; k < ch; k++) acc[k] += (k === alfa ? src[o + k] : src[o + k] * av) * w;
        }
        const d = (y * dw + x) * ch;
        for (let k = 0; k < ch; k++) tmp[d + k] = acc[k] / suma;
      }
    }

    const dst = new Uint16Array(dw * dh * ch);
    for (let y = 0; y < dh; y++) {
      const a = y * ry, b = a + ry;
      for (let x = 0; x < dw; x++) {
        acc.fill(0);
        let suma = 0;
        for (let j = Math.floor(a), fin = Math.min(sh, Math.ceil(b)); j < fin; j++) {
          const w = Math.min(j + 1, b) - Math.max(j, a);
          suma += w;
          const o = (j * dw + x) * ch;
          for (let k = 0; k < ch; k++) acc[k] += tmp[o + k] * w;
        }
        const d = (y * dw + x) * ch;
        if (alfa >= 0) {
          const av = acc[alfa] / suma; // 0..65535
          for (let k = 0; k < ch; k++) {
            if (k === alfa) dst[d + k] = Math.round(av);
            else dst[d + k] = av > 0 ? Math.max(0, Math.min(65535, Math.round(acc[k] / suma / (av / 65535)))) : 0;
          }
        } else {
          for (let k = 0; k < ch; k++) dst[d + k] = Math.round(acc[k] / suma);
        }
      }
    }
    return dst;
  }

  function dibujarEn(origen, ancho, alto, fondoBlanco, leerDespues) {
    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = alto;
    const ctx = lienzo.getContext('2d', { willReadFrequently: !!leerDespues });
    if (fondoBlanco) {
      // JPG no tiene transparencia: fondo blanco para que no quede negro
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, ancho, alto);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(origen, 0, 0, ancho, alto);
    return { lienzo, ctx };
  }

  /* Si hay que achicar a menos de la mitad, se hace de a mitades: sale más nítido que de un solo salto */
  function reducirPixeles(imagen, ancho, alto, fondoBlanco) {
    let origen = imagen;
    let w = imagen.naturalWidth || imagen.width;
    let h = imagen.naturalHeight || imagen.height;
    while (w > ancho * 2 || h > alto * 2) {
      const nw = Math.max(ancho, Math.round(w / 2));
      const nh = Math.max(alto, Math.round(h / 2));
      origen = dibujarEn(origen, nw, nh, false, false).lienzo;
      w = nw;
      h = nh;
    }
    const { ctx } = dibujarEn(origen, ancho, alto, fondoBlanco, true);
    return ctx.getImageData(0, 0, ancho, alto);
  }

  /* Devuelve el Blob reducido, o null si la imagen no supera la calidad (queda sin cambios) */
  async function reducirUna(file, px, slot, usarWorker) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const analisis = Analisis.analizarBytes(bytes);
    const formato = FORMATO_POR_ID[analisis.formatoId];
    if (!formato) throw new Error('Formato no compatible');
    const cab = leerCabecera(bytes) || {};
    const op = opcionesDesdeValores(formato, analisis.valores, cab, bytes);

    let pixeles;
    if (formato === 'png' && cab.prof === 16) {
      // 16 bits por canal: se conservan (el navegador los bajaría a 8)
      const origen = decodificarPNG16(bytes);
      if (Math.max(origen.ancho, origen.alto) <= px) return null;
      const dim = calcularDimensiones(origen.ancho, origen.alto, px);
      pixeles = { data: remuestrear16(origen.muestras, origen.ancho, origen.alto, origen.canales, dim.ancho, dim.alto), width: dim.ancho, height: dim.alto };
    } else {
      const url = URL.createObjectURL(file);
      try {
        const imagen = await cargarImagen(url);
        const nw = imagen.naturalWidth || imagen.width;
        const nh = imagen.naturalHeight || imagen.height;
        if (Math.max(nw, nh) <= px) return null;
        const dim = calcularDimensiones(nw, nh, px);
        pixeles = reducirPixeles(imagen, dim.ancho, dim.alto, formato === 'jpg');
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (formato !== 'png' && !codecsListos) {
      throw new Error('Los codificadores JPG/WebP no se cargaron (revisá la carpeta js/vendor)');
    }
    const codificar = (px, o) => (usarWorker ? slot.w.codificar(px, formato, o) : codificarPixeles(px, formato, o));

    // WebP con pérdida: la calidad que mide el análisis depende del contenido de la imagen, así que codificar con
    // el número estimado no devuelve ese mismo número. Se ajusta en pocos intentos hasta que la reducida mida
    // lo mismo que la original.
    if (formato === 'webp' && !op.lossless && Number.isFinite(analisis.valores && analisis.valores.quality)) {
      return codificarWebPIgualCalidad(pixeles, op, analisis.valores.quality, codificar);
    }
    return codificar(pixeles, op);
  }

  async function calidadMedida(blob) {
    return Analisis.analizarBytes(new Uint8Array(await blob.arrayBuffer())).valores.quality;
  }

  async function codificarWebPIgualCalidad(pixeles, op, objetivo, codificar) {
    const copiar = () => ({ data: pixeles.data.slice(), width: pixeles.width, height: pixeles.height }); // el worker se lleva el buffer
    const probados = new Map(); // calidad pedida -> { blob, medida }
    let q = Math.max(0, Math.min(100, objetivo));
    for (let intento = 0; intento < 4; intento++) {
      const blob = await codificar(copiar(), Object.assign({}, op, { quality: q }));
      const medida = await calidadMedida(blob);
      probados.set(q, { blob, medida });
      if (medida === objetivo) break;
      const siguiente = Math.max(0, Math.min(100, q + (objetivo - medida)));
      if (siguiente === q || probados.has(siguiente)) break;
      q = siguiente;
    }
    // se queda con la que más se acerca a la calidad original (a igualdad, la que pesa menos)
    let mejor = null;
    probados.forEach((c) => {
      const dif = Math.abs(c.medida - objetivo);
      if (!mejor || dif < mejor.dif || (dif === mejor.dif && c.blob.size < mejor.blob.size)) mejor = { dif, blob: c.blob };
    });
    return mejor.blob;
  }

  /* Reintenta hasta MAX_INTENTOS veces (nunca la omite en silencio):
     intentos 1-3 en el worker del slot (si murió, crea uno nuevo); 4-5 (o sin workers) en la página */
  async function reducirConReintentos(file, px, slot, alReintentar) {
    let ultimoError;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
      try {
        if (slot && slot.w.muerto && intento <= 3) {
          slot.w.terminar();
          try { slot.w = await crearTrabajador(); } catch (_) { /* si no arranca, usa la página */ }
        }
        const usarWorker = !!slot && !slot.w.muerto && intento <= 3;
        return await reducirUna(file, px, slot, usarWorker);
      } catch (error) {
        ultimoError = error;
        if (intento < MAX_INTENTOS) {
          alReintentar(file, intento + 1);
          await pausa(400 * intento);
        }
      }
    }
    throw ultimoError;
  }

  /* =====================================================================
     4) Zips (mismo funcionamiento que en las tarjetas de conversión)
     ===================================================================== */
  function limpiarLista() {
    lista.replaceChildren();
    partes = [];
    fallidas = [];
    usadosGlobal = new Set();
    btnReintentar.hidden = true;
  }

  function describirParte(parte, extra = '') {
    const marca = parte.descargado ? ' · descargado ✓' : '';
    parte.detalle.textContent = ` — ${parte.cantidad} imágenes, ${formatoTamano(parte.bytes)}${marca}${extra}`;
  }

  function crearParte() {
    const numero = partes.length + 1;
    const fila = document.createElement('li');
    fila.className = 'zip-fila';
    const textos = document.createElement('div');
    const nombre = document.createElement('strong');
    nombre.textContent = `zip${numero}`;
    const detalle = document.createElement('span');
    detalle.className = 'zip-detalle';
    const boton = document.createElement('button');
    boton.className = 'btn-zip';
    boton.textContent = 'Descargar';
    boton.disabled = true; // se habilita recién cuando el .zip está armado
    textos.append(nombre, detalle);
    fila.append(textos, boton);
    lista.appendChild(fila);

    // cada parte tiene su propio JSZip: no se comparte nada mutable entre partes
    const parte = {
      nombreArchivo: `imagenes_reducidas_${pxUsado}px_zip${numero}.zip`,
      zip: new JSZip(), blob: null, bytes: 0, cantidad: 0, descargado: false, detalle, boton
    };
    boton.addEventListener('click', async () => {
      boton.disabled = true;
      try {
        if (!parte.blob) { await cerrarParte(parte); return; } // reintento de un armado fallido
        const guardado = await descargarArchivo(parte.nombreArchivo, parte.blob);
        if (guardado) { parte.descargado = true; describirParte(parte); }
      } finally {
        if (parte.blob || parte.zip) boton.disabled = false;
      }
    });
    partes.push(parte);
    describirParte(parte, ' (en curso)');
    return parte;
  }

  /* Arma el .zip de una parte. Reintenta; si agota los intentos deja el botón en "Reintentar armado"
     y conserva las imágenes de esa parte en memoria (no se pierde nada). */
  async function cerrarParte(parte) {
    parte.boton.disabled = true;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
      try {
        describirParte(parte, intento > 1
          ? ` · armando el .zip (intento ${intento} de ${MAX_INTENTOS})...`
          : ' · armando el .zip...');
        parte.blob = await parte.zip.generateAsync({ type: 'blob' });
        parte.zip = null; // libera las imágenes sueltas de esta parte
        parte.bytes = parte.blob.size;
        parte.boton.textContent = 'Descargar';
        parte.boton.disabled = false;
        describirParte(parte);
        return true;
      } catch (error) {
        console.error('Error armando el .zip (intento ' + intento + '):', error);
        if (intento < MAX_INTENTOS) await pausa(1000 * intento);
      }
    }
    parte.boton.textContent = 'Reintentar armado';
    parte.boton.disabled = false;
    describirParte(parte, ' · no se pudo armar el .zip');
    return false;
  }

  /* =====================================================================
     5) Reducir el lote y empaquetar
     ===================================================================== */
  async function reducirYEmpaquetar(aProcesar, px, modoRapido, maximoWorkers) {
    const total = aProcesar.length;
    const fallidos = [];
    const omitidas = [];
    let reducidas = 0;
    let sinCambios = 0;
    let hechas = 0;
    let aviso = '';
    let pool = null;

    const aReducir = aProcesar.filter(it => it.soportado && it.largo > px).length;
    if (modoRapido && aReducir > 1) {
      estado.textContent = 'Iniciando modo rápido...';
      try {
        pool = await crearPool(aReducir, maximoWorkers);
      } catch (error) {
        console.warn('Modo rápido no disponible:', error);
        aviso = `[Modo rápido no disponible: ${error.message}] `;
      }
    }

    const avisarReintento = (archivo, intento) => {
      estado.textContent = `${aviso}Reintentando "${archivo.name}" (intento ${intento} de ${MAX_INTENTOS})...`;
    };

    async function intentar(item, slot) {
      let resultado;
      try {
        if (item.largo <= px) {
          resultado = { blob: item.file, igual: true };         // no supera la calidad: no se toca
        } else if (!item.soportado) {
          resultado = { omitida: true };
        } else {
          const blob = await reducirConReintentos(item.file, px, slot, avisarReintento);
          resultado = blob ? { blob } : { blob: item.file, igual: true };
        }
      } catch (error) {
        console.error('Error procesando:', item.file.name, error);
        resultado = { error };
      }
      hechas++;
      estado.textContent = `${aviso}Procesando ${hechas} de ${total}... (zips: ${partes.length})`;
      return resultado;
    }

    // procesa un lote: en paralelo si hay workers, de a una si no
    async function procesarLote(lote) {
      const resultados = new Array(lote.length);
      if (!pool) {
        for (let k = 0; k < lote.length; k++) {
          resultados[k] = await intentar(lote[k], null);
          await pausa(0); // deja respirar a la interfaz
        }
        return resultados;
      }
      let siguiente = 0;
      async function bucle(slot) {
        while (true) {
          const k = siguiente++; // síncrono: dos bucles nunca toman el mismo índice
          if (k >= lote.length) return;
          resultados[k] = await intentar(lote[k], slot);
        }
      }
      await Promise.all(pool.map(bucle));
      return resultados;
    }

    const tamanoLote = pool ? pool.length * 4 : 1;
    let parte = null;
    try {
      for (let desde = 0; desde < total; desde += tamanoLote) {
        const lote = aProcesar.slice(desde, desde + tamanoLote);
        const resultados = await procesarLote(lote);

        // se empaqueta en el orden original
        for (let k = 0; k < lote.length; k++) {
          const r = resultados[k];
          if (r.omitida) { omitidas.push(lote[k]); continue; }
          if (!r.blob) { fallidos.push({ item: lote[k], error: r.error }); continue; }

          // si esta imagen haría pasar la parte de 1 GB, se cierra y empieza otra
          if (parte && parte.cantidad > 0 && parte.bytes + r.blob.size > LIMITE_PARTE) {
            await cerrarParte(parte);
            parte = null;
          }
          if (!parte) parte = crearParte();
          parte.zip.file(nombreUnico(lote[k].file.name, usadosGlobal), r.blob);
          parte.bytes += r.blob.size;
          parte.cantidad++;
          if (r.igual) sinCambios++; else reducidas++;
          describirParte(parte, ' (en curso)');
        }
      }
      if (parte && parte.cantidad > 0) await cerrarParte(parte);
    } finally {
      if (pool) cerrarPool(pool);
    }
    return { fallidos, omitidas, reducidas, sinCambios, aviso };
  }

  function bloquear(bloqueado) {
    input.disabled = bloqueado;
    cajaCalidades.querySelectorAll('input').forEach((r) => { r.disabled = bloqueado; });
    btn.disabled = bloqueado || items.length === 0;
    btnReintentar.disabled = bloqueado;
  }

  async function correr(aProcesar, px) {
    ocupado = true;
    conversionesActivas++;
    chkBloquear.disabled = true;
    chkRapido.disabled = true;
    sincronizarMaxWorkers();
    bloquear(true);

    try {
      // se decide ACÁ (y se lee una sola vez): rápido solo con más de 1 imagen
      const modoRapido = chkRapido.checked && aProcesar.length > 1 && typeof Worker !== 'undefined';
      const maximoWorkers = leerMaximoWorkers();
      const { fallidos, omitidas, reducidas, sinCambios, aviso } = await reducirYEmpaquetar(aProcesar, px, modoRapido, maximoWorkers);

      fallidas = fallidos.map(f => f.item);
      btnReintentar.hidden = fallidas.length === 0;

      let mensaje = `${aviso}Listo: ${reducidas} reducida(s) y ${sinCambios} sin cambios, en ${partes.length} zip(s).`;
      const sinArmar = partes.filter(p => !p.blob).length;
      if (sinArmar > 0) mensaje += ` ${sinArmar} zip(s) no se pudieron armar: usá "Reintentar armado".`;
      if (omitidas.length > 0) {
        const nombres = omitidas.slice(0, 10).map(it => it.file.name).join(', ') + (omitidas.length > 10 ? '…' : '');
        mensaje += ` ${omitidas.length} no se pudieron reducir (formato no compatible o animadas) y no se incluyeron: ${nombres}.`;
      }
      if (fallidas.length > 0) {
        const nombres = fallidas.slice(0, 10).map(it => it.file.name).join(', ') + (fallidas.length > 10 ? '…' : '');
        mensaje += ` ${fallidas.length} imagen(es) fallaron tras ${MAX_INTENTOS} intentos: ${nombres}.`;
      }
      estado.textContent = mensaje;
    } catch (error) {
      console.error('Error al reducir:', error);
      estado.textContent = 'Ocurrió un error al reducir las imágenes.';
    } finally {
      ocupado = false;
      conversionesActivas--;
      chkBloquear.disabled = conversionesActivas > 0;
      chkRapido.disabled = conversionesActivas > 0;
      sincronizarMaxWorkers();
      bloquear(false);
      actualizarResumen();
    }
  }

  /* =====================================================================
     6) Eventos
     ===================================================================== */
  input.addEventListener('change', async () => {
    if (ocupado) return;
    const elegidas = Array.from(input.files);
    if (elegidas.length === 0) return;

    ocupado = true;
    items = [];
    zonaCalidades.hidden = true;
    contador.textContent = 'Imágenes seleccionadas: 0';
    bloquear(true);
    const ilegibles = [];
    try {
      for (let i = 0; i < elegidas.length; i++) {
        estado.textContent = `Leyendo tamaños... ${i + 1} de ${elegidas.length}`;
        try {
          items.push(await leerImagen(elegidas[i]));
        } catch (error) {
          console.error('No se pudo leer:', elegidas[i].name, error);
          ilegibles.push(elegidas[i].name);
        }
        if (i % 10 === 9) await pausa(0); // deja respirar a la interfaz
      }
      contador.textContent = `Imágenes seleccionadas: ${items.length}`;
      estado.textContent = ilegibles.length
        ? `${ilegibles.length} archivo(s) no se pudieron leer y se omitieron: ${ilegibles.slice(0, 10).join(', ')}${ilegibles.length > 10 ? '…' : ''}.`
        : '';
      if (items.length > 0) mostrarCalidades();
    } finally {
      input.value = '';
      ocupado = false;
      bloquear(false);
      actualizarResumen();
    }
  });

  btn.addEventListener('click', async () => {
    if (ocupado || items.length === 0) return;
    const px = pxElegido();
    const hayTrabajo = items.some(it => it.largo > px);
    if (!hayTrabajo) {
      estado.textContent = 'Con esa calidad ninguna imagen necesita reducirse. Elegí una calidad menor.';
      return;
    }
    if (partes.some(p => !p.descargado) &&
        !confirm('Hay zips de la reducción anterior que no descargaste. Si reducís de nuevo se descartan. ¿Seguir?')) {
      return;
    }
    limpiarLista();
    pxUsado = px;
    await correr(items.slice(), px);
  });

  // reintenta SOLO las imágenes que fallaron y las agrega como zips nuevos al final de la lista
  btnReintentar.addEventListener('click', async () => {
    if (ocupado || fallidas.length === 0) return;
    await correr(fallidas.slice(), pxUsado);
  });
})();
