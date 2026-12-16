/* Tarjeta "Reducir tamaño".
   - Los objetivos son ANCHOS en píxeles, nunca el lado más largo.
   - El alto se calcula con la misma escala porcentual que el ancho.
   - Las imágenes que no necesitan reducción o cuyo formato no se puede reencodar
     se incluyen en el ZIP sin modificarlas.
   - Se conserva el nombre/extension y, cuando el codificador lo permite, los ajustes
     detectados de formato y compresión.
*/
(function () {
  const FORMATO_POR_ID = { jpeg: 'jpg', png: 'png', webp: 'webp' };

  // Resoluciones comunes expresadas como ANCHO real en píxeles.
  // No se usan etiquetas ambiguas como "1K".
  const ANCHOS_COMUNES = [
    [7680, '8K UHD'],
    [5120, '5K'],
    [4096, '4K DCI'],
    [3840, '4K UHD'],
    [2560, 'QHD'],
    [2048, '2K DCI'],
    [1920, 'Full HD'],
    [1600, 'HD+'],
    [1440, '1440 px'],
    [1366, '1366 px'],
    [1280, 'HD 720p'],
    [1080, '1080 px de ancho'],
    [1024, '1024 px'],
    [854, '480p'],
    [720, '720 px de ancho'],
    [640, '360p'],
    [480, '480 px de ancho'],
    [426, '240p'],
    [360, '360 px de ancho'],
    [256, '256 px']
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
  const etiquetaCalidades = zonaCalidades.querySelector('.grupo-etiqueta');
  if (etiquetaCalidades) etiquetaCalidades.textContent = 'Ancho máximo de imagen y anchos de destino (píxeles)';

  let items = []; // { file, ancho, alto, formatoId, soportado, razon }
  let ocupado = false;
  let partes = [];
  let fallidas = [];
  let usadosGlobal = new Set();
  let anchoUsado = 0;

  const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const u16le = (b, o) => b[o] | (b[o + 1] << 8);
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

  /* Lee solamente los datos necesarios para identificar el formato, dimensiones y
     algunas características que determinan si el reencodificador puede conservarlo. */
  function leerCabecera(b) {
    if (b.length >= 12 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
      let i = 2;
      while (i + 4 <= b.length) {
        if (b[i] !== 0xFF) { i++; continue; }
        const m = b[i + 1];
        if (m === 0xFF) { i++; continue; }
        if (m === 0x00 || m === 0x01 || (m >= 0xD0 && m <= 0xD8)) { i += 2; continue; }
        if (m === 0xD9 || m === 0xDA) break;
        if (i + 4 > b.length) break;
        const len = (b[i + 2] << 8) | b[i + 3];
        if (len < 2 || i + 2 + len > b.length) break;
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
          const d = i + 4;
          const precision = b[d];
          const alto = (b[d + 1] << 8) | b[d + 2];
          const ancho = (b[d + 3] << 8) | b[d + 4];
          const componentes = b[d + 5];
          const hv = componentes > 0 ? b[d + 7] : 0x11;
          const h = hv >> 4, v = hv & 15;
          const mapa = { '1x1': '444', '2x1': '422', '2x2': '420', '1x2': '440', '4x1': '411', '4x2': '410' };
          return { formatoId: 'jpeg', ancho, alto, precision, componentes, subsampling: componentes === 1 ? 'gris' : (mapa[`${h}x${v}`] || `${h}x${v}`), animado: false };
        }
        i += 2 + len;
      }
      return { formatoId: 'jpeg', incompleto: true };
    }

    if (b.length >= 29 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') {
      const ancho = u32be(b, 16), alto = u32be(b, 20);
      let o = 8, animado = false, llegoAIdat = false;
      while (o + 12 <= b.length) {
        const len = u32be(b, o);
        if (o + 12 + len > b.length) break;
        const tipo = ascii(b, o + 4, 4);
        if (tipo === 'acTL') animado = true;
        if (tipo === 'IDAT') { llegoAIdat = true; break; }
        if (tipo === 'IEND') break;
        o += 12 + len;
      }
      return llegoAIdat && ancho && alto
        ? { formatoId: 'png', ancho, alto, animado, prof: b[24], color: b[25], entrelazado: b[28] }
        : { formatoId: 'png', incompleto: true };
    }

    if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
      let o = 12;
      while (o + 8 <= b.length) {
        const tipo = ascii(b, o, 4);
        const len = u32le(b, o + 4);
        const d = o + 8;
        if (d + Math.min(len, 10) > b.length) break;
        if (tipo === 'VP8X' && len >= 10) {
          return {
            formatoId: 'webp', animado: !!(b[d] & 2),
            ancho: 1 + (b[d + 4] | (b[d + 5] << 8) | (b[d + 6] << 16)),
            alto: 1 + (b[d + 7] | (b[d + 8] << 8) | (b[d + 9] << 16))
          };
        }
        if (tipo === 'VP8 ' && len >= 10) {
          const tag = b[d] | (b[d + 1] << 8) | (b[d + 2] << 16);
          if ((tag & 1) === 0) return { formatoId: 'webp', animado: false, ancho: u16le(b, d + 6) & 0x3FFF, alto: u16le(b, d + 8) & 0x3FFF };
        }
        if (tipo === 'VP8L' && len >= 5) {
          const v = u32le(b, d + 1);
          return { formatoId: 'webp', animado: false, ancho: (v & 0x3FFF) + 1, alto: ((v >>> 14) & 0x3FFF) + 1 };
        }
        o = d + len + (len & 1);
      }
    }
    return null;
  }

  function dimensionesConNavegador(file) {
    const url = URL.createObjectURL(file);
    return cargarImagen(url).then((img) => ({
      ancho: img.naturalWidth || img.width,
      alto: img.naturalHeight || img.height
    })).finally(() => URL.revokeObjectURL(url));
  }

  async function leerImagen(file) {
    let bytes = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
    let cab = leerCabecera(bytes);
    if (cab && cab.incompleto && file.size > bytes.length) {
      bytes = new Uint8Array(await file.arrayBuffer());
      cab = leerCabecera(bytes);
    }

    let dimensiones = null;
    // En JPEG se consulta al navegador para respetar la orientación EXIF al calcular el ancho visible.
    // Para PNG/WebP se usan las dimensiones de cabecera y se evita decodificar cada imagen al seleccionarla.
    if (!cab || cab.incompleto || cab.formatoId === 'jpeg') {
      try { dimensiones = await dimensionesConNavegador(file); } catch (_) { /* se usa la cabecera */ }
    }
    const ancho = dimensiones?.ancho || cab?.ancho || 0;
    const alto = dimensiones?.alto || cab?.alto || 0;
    const formatoId = cab?.formatoId || null;

    let soportado = ['jpeg', 'png', 'webp'].includes(formatoId) && !!ancho && !!alto && !cab?.animado;
    let razon = '';
    if (cab?.animado) { soportado = false; razon = 'animada'; }
    if (formatoId === 'jpeg' && cab && !cab.incompleto) {
      if (cab.precision !== 8) { soportado = false; razon = 'JPEG con precisión distinta de 8 bits'; }
      else if (cab.componentes > 1 && !['444', '420'].includes(cab.subsampling)) {
        soportado = false;
        razon = `submuestreo JPEG ${cab.subsampling} no compatible con el codificador actual`;
      }
    }
    if (!formatoId) { soportado = false; razon = 'formato no compatible'; }
    if (!ancho || !alto) { soportado = false; razon = 'no se pudieron leer las dimensiones'; }

    return { file, ancho, alto, formatoId, soportado, razon };
  }

  /* ================================================================
     Opciones de ancho y resumen
     ================================================================ */
  function maximoAncho() {
    return items.reduce((m, it) => Math.max(m, it.ancho || 0), 0);
  }

  function crearPastilla(px, texto, marcada) {
    const etiqueta = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'ancho_reducir';
    radio.value = String(px);
    radio.checked = !!marcada;
    const span = document.createElement('span');
    span.textContent = texto;
    etiqueta.append(radio, span);
    return etiqueta;
  }

  function anchoElegido() {
    const marcada = cajaCalidades.querySelector('input:checked');
    return marcada ? parseInt(marcada.value, 10) : 0;
  }

  function mostrarCalidades() {
    const max = maximoAncho();
    cajaCalidades.replaceChildren();
    const titulo = document.createElement('p');
    titulo.className = 'ayuda';
    titulo.textContent = max
      ? `Mayor ancho encontrado: ${max} px. Elegí un ancho máximo inferior.`
      : 'No se pudieron leer anchos de las imágenes. Se incluirán en el ZIP sin modificarlas.';
    cajaCalidades.appendChild(titulo);

    const opciones = ANCHOS_COMUNES.filter(([px]) => px < max);
    opciones.forEach(([px, nombre], i) => {
      const aReducir = items.filter(it => it.ancho > px && it.soportado).length;
      const sinModificar = items.length - aReducir;
      const texto = `${nombre} · ${px} px de ancho · ${aReducir} se reducen · ${sinModificar} quedan iguales`;
      cajaCalidades.appendChild(crearPastilla(px, texto, i === 0));
    });

    if (opciones.length === 0) {
      const aviso = document.createElement('p');
      aviso.className = 'ayuda';
      aviso.textContent = 'No hay una resolución común menor que el ancho máximo detectado.';
      cajaCalidades.appendChild(aviso);
    }
    zonaCalidades.hidden = false;
    actualizarResumen();
  }

  function actualizarResumen() {
    const px = anchoElegido();
    const max = maximoAncho();
    const aReducir = px ? items.filter(it => it.soportado && it.ancho > px).length : 0;
    const sinModificar = items.length - aReducir;
    const sinFormato = items.filter(it => !it.soportado).length;
    let texto = `Mayor ancho: ${max || 'desconocido'} px.`;
    if (px) texto += ` Con el objetivo de ${px} px: se reducen ${aReducir} imágenes y ${sinModificar} se incluyen sin cambios.`;
    if (sinFormato) texto += ` ${sinFormato} no se modifican porque su formato, profundidad o submuestreo no se puede reproducir con seguridad.`;
    if (aReducir) texto += ' Se conservan los metadatos incrustados compatibles (EXIF, XMP, IPTC/comentarios y resolución, según el formato). Los perfiles de color personalizados se normalizan a sRGB para no adjuntar un perfil que ya no describa los píxeles.';
    resumen.textContent = texto;
    btn.disabled = ocupado || items.length === 0 || !px;
  }

  cajaCalidades.addEventListener('change', actualizarResumen);

  /* ================================================================
     Lectura de ajustes de compresión y dimensiones proporcionales
     ================================================================ */
  function leerPaletaPNG(b) {
    let paleta = null, trns = null, o = 8;
    while (o + 12 <= b.length) {
      const len = u32be(b, o);
      if (o + 12 + len > b.length) break;
      const tipo = ascii(b, o + 4, 4);
      if (tipo === 'PLTE') paleta = b.slice(o + 8, o + 8 + len);
      else if (tipo === 'tRNS') trns = b.slice(o + 8, o + 8 + len);
      else if (tipo === 'IDAT' || tipo === 'IEND') break;
      o += 12 + len;
    }
    return { paleta, trns };
  }

  function opcionesDesdeValores(formato, v, cab, bytes) {
    v = v || {};
    cab = cab || {};
    const num = (x, defecto) => Number.isFinite(x) ? x : defecto;

    if (formato === 'jpg') {
      return {
        quality: num(v.quality, 100),
        subsampling: v.subsampling === '444' ? '444' : '420',
        progressive: !!v.progressive,
        optimize: !!v.optimize,
        gris: cab.componentes === 1
      };
    }

    if (formato === 'png') {
      const op = { nivel: num(v.nivel, 6), filtro: v.filtro || 'adaptativo', entrelazado: !!v.entrelazado };
      if (Number.isFinite(cab.color) && Number.isFinite(cab.prof)) {
        const tipo = { color: cab.color, prof: cab.prof };
        if (cab.color === 3) {
          const { paleta, trns } = leerPaletaPNG(bytes);
          if (paleta && paleta.length >= 3) { tipo.paleta = paleta; tipo.trns = trns; }
          else { tipo.color = 2; tipo.prof = 8; }
        }
        op.png = tipo;
      }
      return op;
    }

    return {
      lossless: v.lossless !== false,
      quality: num(v.quality, 100),
      method: 4,
      alpha_quality: num(v.alpha_quality, 100),
      pass: 1,
      sns_strength: num(v.sns_strength, 50)
    };
  }

  // El ancho elegido es exacto. El alto se deriva de la escala y se redondea al píxel entero más cercano.
  function calcularDimensiones(anchoOriginal, altoOriginal, anchoObjetivo) {
    if (!Number.isFinite(anchoOriginal) || !Number.isFinite(altoOriginal) || anchoOriginal <= 0 || altoOriginal <= 0) {
      throw new Error('Dimensiones de imagen inválidas');
    }
    if (anchoObjetivo >= anchoOriginal) return { ancho: anchoOriginal, alto: altoOriginal };
    const escala = anchoObjetivo / anchoOriginal;
    return {
      ancho: anchoObjetivo,
      alto: Math.max(1, Math.round(altoOriginal * escala))
    };
  }

  /* ================================================================
     PNG de 16 bits: se decodifica sin convertir las muestras a 8 bits
     ================================================================ */
  const ADAM7_LOCAL = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

  function desfiltrarPNG(tipo, fila, previa, bpp) {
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

  function decodificarPNG16(bytes) {
    let o = 8, ihdr = null;
    const trozos = [];
    while (o + 12 <= bytes.length) {
      const len = u32be(bytes, o);
      if (o + 12 + len > bytes.length) throw new Error('PNG truncado');
      const tipo = ascii(bytes, o + 4, 4);
      const d = o + 8;
      if (tipo === 'IHDR') ihdr = { ancho: u32be(bytes, d), alto: u32be(bytes, d + 4), prof: bytes[d + 8], color: bytes[d + 9], entrelazado: bytes[d + 12] };
      else if (tipo === 'IDAT') trozos.push(bytes.subarray(d, d + len));
      else if (tipo === 'IEND') break;
      o += 12 + len;
    }
    const canales = ihdr && { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.color];
    if (!ihdr || !trozos.length || !canales || ihdr.prof !== 16) throw new Error('PNG de 16 bits no reconocido');

    const unido = new Uint8Array(trozos.reduce((s, t) => s + t.length, 0));
    let pos = 0;
    trozos.forEach(t => { unido.set(t, pos); pos += t.length; });
    const crudo = pako.inflate(unido);
    const { ancho: w, alto: h } = ihdr;
    const bpp = canales * 2;
    const muestras = new Uint16Array(w * h * canales);
    const pasadas = ihdr.entrelazado ? ADAM7_LOCAL : [[0, 0, 1, 1]];

    pos = 0;
    for (const [x0, y0, dx, dy] of pasadas) {
      const pw = Math.ceil((w - x0) / dx), ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const bytesFila = pw * bpp;
      let previa = new Uint8Array(bytesFila);
      for (let r = 0; r < ph; r++) {
        const tipoFiltro = crudo[pos];
        const actual = crudo.slice(pos + 1, pos + 1 + bytesFila);
        if (actual.length !== bytesFila) throw new Error('Datos PNG incompletos');
        pos += 1 + bytesFila;
        desfiltrarPNG(tipoFiltro, actual, previa, bpp);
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

  function remuestrear16(src, sw, sh, ch, dw, dh) {
    const alfa = ch === 2 ? 1 : (ch === 4 ? 3 : -1);
    const rx = sw / dw, ry = sh / dh;
    const acc = new Float64Array(4);
    const tmp = new Float32Array(sh * dw * ch);

    for (let y = 0; y < sh; y++) {
      const fila = y * sw * ch;
      for (let x = 0; x < dw; x++) {
        const a = x * rx, b = a + rx;
        acc.fill(0);
        let suma = 0;
        for (let i = Math.floor(a), fin = Math.min(sw, Math.ceil(b)); i < fin; i++) {
          const peso = Math.min(i + 1, b) - Math.max(i, a);
          suma += peso;
          const o = fila + i * ch;
          const av = alfa >= 0 ? src[o + alfa] / 65535 : 1;
          for (let k = 0; k < ch; k++) acc[k] += (k === alfa ? src[o + k] : src[o + k] * av) * peso;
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
          const peso = Math.min(j + 1, b) - Math.max(j, a);
          suma += peso;
          const o = (j * dw + x) * ch;
          for (let k = 0; k < ch; k++) acc[k] += tmp[o + k] * peso;
        }
        const d = (y * dw + x) * ch;
        if (alfa >= 0) {
          const av = acc[alfa] / suma;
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

  /* ================================================================
     Conservación de metadatos incrustados
     ================================================================ */
  function ajustarExif(datos, ancho, alto, normalizarOrientacion = true) {
    // JPEG/WebP suelen envolver TIFF con "Exif\\0\\0"; PNG eXIf suele empezar directo en TIFF.
    let base = 0;
    if (datos.length >= 6 && datos[0] === 0x45 && datos[1] === 0x78 && datos[2] === 0x69 && datos[3] === 0x66 && datos[4] === 0 && datos[5] === 0) base = 6;
    if (base + 8 > datos.length) return datos;

    const little = datos[base] === 0x49 && datos[base + 1] === 0x49;
    if (!little && !(datos[base] === 0x4D && datos[base + 1] === 0x4D)) return datos;
    const vista = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
    const leer16 = (p) => (p >= base && p + 2 <= datos.length) ? vista.getUint16(p, little) : null;
    const leer32 = (p) => (p >= base && p + 4 <= datos.length) ? vista.getUint32(p, little) : null;
    const escribir16 = (p, n) => { if (p >= base && p + 2 <= datos.length) vista.setUint16(p, n, little); };
    const escribir32 = (p, n) => { if (p >= base && p + 4 <= datos.length) vista.setUint32(p, n, little); };
    if (leer16(base + 2) !== 42) return datos;

    const tamTipo = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
    const visitados = new Set();

    function valorEntrada(entrada, tipo, cantidad) {
      if (!cantidad || !tamTipo[tipo]) return null;
      const bytes = tamTipo[tipo] * cantidad;
      const p = bytes <= 4 ? entrada + 8 : base + (leer32(entrada + 8) || 0);
      if (tipo === 3) return leer16(p);
      if (tipo === 4 || tipo === 9) return leer32(p);
      return null;
    }

    function modificarEntrada(entrada, tipo, cantidad, valor) {
      if (!cantidad || !tamTipo[tipo]) return;
      const bytes = tamTipo[tipo] * cantidad;
      const p = bytes <= 4 ? entrada + 8 : base + (leer32(entrada + 8) || 0);
      if (tipo === 3 && valor <= 0xFFFF) escribir16(p, valor);
      else if (tipo === 4 || tipo === 9) escribir32(p, valor >>> 0);
    }

    function recorrerIFD(relativo, nivel) {
      if (nivel > 4 || !relativo) return;
      const ifd = base + relativo;
      if (visitados.has(ifd) || ifd + 2 > datos.length) return;
      visitados.add(ifd);
      const cantidad = leer16(ifd);
      if (cantidad === null || cantidad > 4096 || ifd + 2 + cantidad * 12 > datos.length) return;
      let subIFD = 0;
      for (let i = 0; i < cantidad; i++) {
        const e = ifd + 2 + i * 12;
        const tag = leer16(e), tipo = leer16(e + 2), n = leer32(e + 4);
        if (tag === null || tipo === null || n === null) continue;
        if (tag === 0x0112 && normalizarOrientacion) modificarEntrada(e, tipo, n, 1); // Orientation: si canvas giró los píxeles, se neutraliza.
        else if (tag === 0x0100 || tag === 0xA002) modificarEntrada(e, tipo, n, ancho);
        else if (tag === 0x0101 || tag === 0xA003) modificarEntrada(e, tipo, n, alto);
        else if (tag === 0x8769 && (tipo === 4 || tipo === 3)) subIFD = valorEntrada(e, tipo, n) || 0;
      }
      if (subIFD) recorrerIFD(subIFD, nivel + 1);
    }

    const primerIFD = leer32(base + 4);
    if (primerIFD) recorrerIFD(primerIFD, 0);
    return datos;
  }

  function crc32PNG(datos) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < datos.length; i++) {
      crc ^= datos[i];
      for (let j = 0; j < 8; j++) crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function crearChunkPNG(tipo, datos) {
    const salida = new Uint8Array(12 + datos.length);
    const vista = new DataView(salida.buffer);
    vista.setUint32(0, datos.length, false);
    for (let i = 0; i < 4; i++) salida[4 + i] = tipo.charCodeAt(i);
    salida.set(datos, 8);
    vista.setUint32(8 + datos.length, crc32PNG(salida.subarray(4, 8 + datos.length)), false);
    return salida;
  }

  function leerChunksPNG(datos) {
    const firmaPNG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (datos.length < 8 || firmaPNG.some((v, i) => datos[i] !== v)) throw new Error('PNG de origen inválido');
    const chunks = [];
    let o = 8;
    while (o + 12 <= datos.length) {
      const len = u32be(datos, o);
      if (o + 12 + len > datos.length) throw new Error('Chunk PNG truncado');
      chunks.push({ tipo: ascii(datos, o + 4, 4), inicio: o, fin: o + 12 + len, datos: datos.subarray(o + 8, o + 8 + len) });
      o += 12 + len;
      if (chunks[chunks.length - 1].tipo === 'IEND') break;
    }
    return chunks;
  }

  function extraerMetadatosPNG(origen, ancho, alto, conservarPerfilOriginal) {
    const chunks = leerChunksPNG(origen);
    const metadatos = [];
    let tieneSRGB = false;
    let tienePerfilColor = false;
    for (const c of chunks) {
      const tipo = c.tipo;
      if (tipo === 'iCCP' || tipo === 'gAMA' || tipo === 'cHRM') tienePerfilColor = true;
      if (tipo === 'sRGB') tieneSRGB = true;

      if (tipo === 'eXIf') {
        const exif = c.datos.slice();
        ajustarExif(exif, ancho, alto, !conservarPerfilOriginal);
        metadatos.push(crearChunkPNG('eXIf', exif));
      } else if (['tEXt', 'zTXt', 'iTXt', 'pHYs'].includes(tipo)) {
        metadatos.push(origen.slice(c.inicio, c.fin));
      } else if (conservarPerfilOriginal && ['iCCP', 'gAMA', 'cHRM', 'sRGB'].includes(tipo)) {
        metadatos.push(origen.slice(c.inicio, c.fin));
      } else if (!conservarPerfilOriginal && tipo === 'sRGB') {
        metadatos.push(origen.slice(c.inicio, c.fin));
      } else {
        // PNG permite copiar chunks auxiliares desconocidos cuando su cuarto carácter es minúscula
        // (safe-to-copy). Se excluyen chunks ligados a píxeles/paletas y datos de firma.
        const auxiliar = tipo.charCodeAt(0) >= 97 && tipo.charCodeAt(0) <= 122;
        const seguro = tipo.charCodeAt(3) >= 97 && tipo.charCodeAt(3) <= 122;
        const excluidos = ['IHDR', 'PLTE', 'tRNS', 'bKGD', 'hIST', 'sPLT', 'IDAT', 'IEND', 'acTL', 'fcTL', 'fdAT', 'dSIG'];
        if (auxiliar && seguro && !excluidos.includes(tipo)) metadatos.push(origen.slice(c.inicio, c.fin));
      }
    }

    // El lienzo de 8 bits entrega muestras sRGB. Si el original usaba un perfil/gamma propio,
    // se declara correctamente sRGB en el archivo nuevo en vez de adjuntar un perfil ya obsoleto.
    if (!conservarPerfilOriginal && tienePerfilColor && !tieneSRGB) {
      metadatos.unshift(crearChunkPNG('sRGB', Uint8Array.of(0)));
    }
    return metadatos;
  }

  async function insertarMetadatosPNG(blob, metadatos) {
    if (!metadatos.length) return blob;
    const salida = new Uint8Array(await blob.arrayBuffer());
    const chunks = leerChunksPNG(salida);
    const ihdr = chunks.find(c => c.tipo === 'IHDR');
    if (!ihdr) throw new Error('El PNG codificado no contiene IHDR');
    const prefijo = salida.subarray(0, ihdr.fin);
    const resto = salida.subarray(ihdr.fin);
    return new Blob([prefijo, ...metadatos, resto], { type: 'image/png' });
  }

  function extraerDensidadJFIF(origen) {
    if (origen.length < 4 || origen[0] !== 0xFF || origen[1] !== 0xD8) return null;
    let o = 2;
    while (o + 4 <= origen.length && origen[o] === 0xFF) {
      while (o < origen.length && origen[o] === 0xFF) o++;
      const marcador = origen[o++];
      if (marcador === 0xDA || marcador === 0xD9) break;
      if (marcador === 0x01 || (marcador >= 0xD0 && marcador <= 0xD7)) continue;
      if (o + 2 > origen.length) break;
      const longitud = (origen[o] << 8) | origen[o + 1];
      if (longitud < 2 || o + longitud > origen.length) break;
      if (marcador === 0xE0 && longitud >= 16 && ascii(origen, o + 2, 5) === 'JFIF\0') {
        return origen.slice(o + 9, o + 14); // unidad + densidades X/Y
      }
      o += longitud;
    }
    return null;
  }

  function aplicarDensidadJFIF(salida, densidad) {
    if (!densidad || salida.length < 4 || salida[0] !== 0xFF || salida[1] !== 0xD8) return;
    let o = 2;
    while (o + 4 <= salida.length && salida[o] === 0xFF) {
      while (o < salida.length && salida[o] === 0xFF) o++;
      const marcador = salida[o++];
      if (marcador === 0xDA || marcador === 0xD9) break;
      if (marcador === 0x01 || (marcador >= 0xD0 && marcador <= 0xD7)) continue;
      if (o + 2 > salida.length) break;
      const longitud = (salida[o] << 8) | salida[o + 1];
      if (longitud < 2 || o + longitud > salida.length) break;
      if (marcador === 0xE0 && longitud >= 16 && ascii(salida, o + 2, 5) === 'JFIF\0') {
        salida.set(densidad, o + 9);
        return;
      }
      o += longitud;
    }
  }

  function extraerMetadatosJPEG(origen, ancho, alto) {
    const metadatos = [];
    if (origen.length < 4 || origen[0] !== 0xFF || origen[1] !== 0xD8) return metadatos;
    let o = 2;
    while (o + 4 <= origen.length) {
      const inicio = o;
      if (origen[o] !== 0xFF) break;
      while (o < origen.length && origen[o] === 0xFF) o++;
      if (o >= origen.length) break;
      const marcador = origen[o++];
      if (marcador === 0xDA || marcador === 0xD9) break; // SOS / EOI
      if (marcador === 0x01 || (marcador >= 0xD0 && marcador <= 0xD7)) continue;
      if (o + 2 > origen.length) break;
      const longitud = (origen[o] << 8) | origen[o + 1];
      if (longitud < 2 || o + longitud > origen.length) break;
      const fin = o + longitud;
      const payload = origen.subarray(o + 2, fin);
      const esICC = marcador === 0xE2 && payload.length >= 12 && ascii(payload, 0, 11) === 'ICC_PROFILE';
      const esSegmentoMetadata = (marcador >= 0xE1 && marcador <= 0xED) || marcador === 0xEF || marcador === 0xFE;
      // APP0 (JFIF) y APP14 (Adobe) describen la codificación, no los metadatos del archivo.
      // El ICC original no se copia: los píxeles ya se normalizaron a sRGB al pasar por canvas.
      if (esSegmentoMetadata && marcador !== 0xE0 && marcador !== 0xEE && !esICC) {
        const segmento = origen.slice(inicio, fin);
        if (marcador === 0xE1 && payload.length >= 6 && ascii(payload, 0, 4) === 'Exif') {
          const exif = segmento.slice(4);
          ajustarExif(exif, ancho, alto);
          segmento.set(exif, 4);
        }
        metadatos.push(segmento);
      }
      o = fin;
    }
    return metadatos;
  }

  async function insertarMetadatosJPEG(blob, metadatos, densidad) {
    if (!metadatos.length && !densidad) return blob;
    const salida = new Uint8Array(await blob.arrayBuffer());
    if (salida.length < 4 || salida[0] !== 0xFF || salida[1] !== 0xD8) throw new Error('El JPEG codificado es inválido');
    // Se conserva la densidad DPI/px por unidad del marcador JFIF, sin copiar miniaturas antiguas.
    aplicarDensidadJFIF(salida, densidad);
    let insertar = 2;
    // JFIF APP0 debe seguir inmediatamente a SOI; se insertan los datos EXIF/XMP/IPTC después de APP0.
    while (insertar + 4 <= salida.length && salida[insertar] === 0xFF && salida[insertar + 1] === 0xE0) {
      const longitud = (salida[insertar + 2] << 8) | salida[insertar + 3];
      if (longitud < 2 || insertar + 2 + longitud > salida.length) break;
      insertar += 2 + longitud;
    }
    return new Blob([salida.subarray(0, insertar), ...metadatos, salida.subarray(insertar)], { type: 'image/jpeg' });
  }

  function leerChunksWebP(datos) {
    if (datos.length < 12 || ascii(datos, 0, 4) !== 'RIFF' || ascii(datos, 8, 4) !== 'WEBP') throw new Error('WebP de origen inválido');
    const limite = Math.min(datos.length, 8 + u32le(datos, 4));
    const chunks = [];
    let o = 12;
    while (o + 8 <= limite) {
      const tipo = ascii(datos, o, 4);
      const len = u32le(datos, o + 4);
      const fin = o + 8 + len + (len & 1);
      if (fin > limite) throw new Error('Chunk WebP truncado');
      chunks.push({ tipo, inicio: o, fin, datos: datos.subarray(o + 8, o + 8 + len) });
      o = fin;
    }
    return chunks;
  }

  function crearChunkWebP(tipo, datos) {
    const salida = new Uint8Array(8 + datos.length + (datos.length & 1));
    for (let i = 0; i < 4; i++) salida[i] = tipo.charCodeAt(i);
    new DataView(salida.buffer).setUint32(4, datos.length, true);
    salida.set(datos, 8);
    return salida;
  }

  function escribir24LE(destino, o, valor) {
    destino[o] = valor & 255;
    destino[o + 1] = (valor >>> 8) & 255;
    destino[o + 2] = (valor >>> 16) & 255;
  }

  function extraerMetadatosWebP(origen, ancho, alto) {
    const chunks = leerChunksWebP(origen);
    const salida = [];
    for (const c of chunks) {
      if (c.tipo === 'EXIF') {
        const exif = c.datos.slice();
        ajustarExif(exif, ancho, alto);
        salida.push({ tipo: 'EXIF', datos: exif });
      } else if (c.tipo === 'XMP ') {
        salida.push({ tipo: 'XMP ', datos: c.datos.slice() });
      }
      // ICCP no se adjunta: las muestras recodificadas ya están en espacio sRGB.
    }
    return salida;
  }

  async function insertarMetadatosWebP(blob, metadatos, ancho, alto) {
    if (!metadatos.length) return blob;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks = leerChunksWebP(bytes);
    const tieneAlfa = chunks.some(c => {
      if (c.tipo === 'ALPH') return true;
      if (c.tipo === 'VP8X') return !!(c.datos[0] & 0x10);
      if (c.tipo === 'VP8L' && c.datos.length >= 5 && c.datos[0] === 0x2F) return !!(u32le(c.datos, 1) & 0x10000000);
      return false;
    });
    const tieneExif = metadatos.some(m => m.tipo === 'EXIF');
    const tieneXmp = metadatos.some(m => m.tipo === 'XMP ');
    const flags = (tieneAlfa ? 0x10 : 0) | (tieneExif ? 0x08 : 0) | (tieneXmp ? 0x04 : 0);
    const vp8x = new Uint8Array(10);
    vp8x[0] = flags;
    escribir24LE(vp8x, 4, Math.max(0, ancho - 1));
    escribir24LE(vp8x, 7, Math.max(0, alto - 1));

    // VP8X siempre va primero; ICCP se omite por la conversión a sRGB.
    // ALPH/VP8/VP8L mantienen el orden original. EXIF y XMP van después de los datos de imagen.
    const imagen = chunks.filter(c => !['VP8X', 'ICCP', 'EXIF', 'XMP '].includes(c.tipo));
    const nuevos = [crearChunkWebP('VP8X', vp8x)];
    for (const c of imagen) nuevos.push(bytes.slice(c.inicio, c.fin));
    for (const m of metadatos) nuevos.push(crearChunkWebP(m.tipo, m.datos));

    const total = 12 + nuevos.reduce((s, c) => s + c.length, 0);
    if (total - 8 > 0xFFFFFFFF) throw new Error('WebP demasiado grande para conservar sus metadatos');
    const resultado = new Uint8Array(total);
    resultado.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    new DataView(resultado.buffer).setUint32(4, total - 8, true);
    resultado.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    let p = 12;
    for (const c of nuevos) { resultado.set(c, p); p += c.length; }
    return new Blob([resultado], { type: 'image/webp' });
  }

  async function conservarMetadatos(blob, original, formato, ancho, alto, png16) {
    if (formato === 'jpg') {
      return insertarMetadatosJPEG(blob, extraerMetadatosJPEG(original, ancho, alto), extraerDensidadJFIF(original));
    }
    if (formato === 'png') {
      const metadatos = extraerMetadatosPNG(original, ancho, alto, !!png16);
      return insertarMetadatosPNG(blob, metadatos);
    }
    if (formato === 'webp') {
      return insertarMetadatosWebP(blob, extraerMetadatosWebP(original, ancho, alto), ancho, alto);
    }
    return blob;
  }

  /* ================================================================
     Redimensionamiento y codificación
     ================================================================ */
  function dibujarEn(origen, ancho, alto, fondoBlanco, leerDespues) {
    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = alto;
    let ctx;
    try { ctx = lienzo.getContext('2d', { willReadFrequently: !!leerDespues, colorSpace: 'srgb' }); }
    catch (_) { ctx = lienzo.getContext('2d', { willReadFrequently: !!leerDespues }); }
    if (fondoBlanco) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, ancho, alto);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(origen, 0, 0, ancho, alto);
    return { lienzo, ctx };
  }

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

  async function calidadMedida(blob) {
    return Analisis.analizarBytes(new Uint8Array(await blob.arrayBuffer())).valores?.quality;
  }

  async function codificarWebPIgualCalidad(pixeles, op, objetivo, codificar) {
    const copiar = () => ({ data: pixeles.data.slice(), width: pixeles.width, height: pixeles.height });
    const probados = new Map();
    let q = Math.max(0, Math.min(100, objetivo));
    for (let intento = 0; intento < 4; intento++) {
      const blob = await codificar(copiar(), Object.assign({}, op, { quality: q }));
      const medida = await calidadMedida(blob);
      probados.set(q, { blob, medida: Number.isFinite(medida) ? medida : q });
      if (medida === objetivo) break;
      const siguiente = Math.max(0, Math.min(100, q + (objetivo - medida)));
      if (siguiente === q || probados.has(siguiente)) break;
      q = siguiente;
    }
    let mejor = null;
    probados.forEach((c) => {
      const dif = Math.abs(c.medida - objetivo);
      if (!mejor || dif < mejor.dif || (dif === mejor.dif && c.blob.size < mejor.blob.size)) mejor = { dif, blob: c.blob };
    });
    return mejor.blob;
  }

  async function reducirUna(file, anchoObjetivo, slot, usarWorker) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const analisis = Analisis.analizarBytes(bytes);
    const formato = FORMATO_POR_ID[analisis.formatoId];
    if (!formato) throw new Error('Formato no compatible');
    const cab = leerCabecera(bytes) || {};
    const op = opcionesDesdeValores(formato, analisis.valores, cab, bytes);

    let pixeles;
    let dim;
    if (formato === 'png' && cab.prof === 16) {
      const origen = decodificarPNG16(bytes);
      if (origen.ancho <= anchoObjetivo) return null;
      dim = calcularDimensiones(origen.ancho, origen.alto, anchoObjetivo);
      pixeles = {
        data: remuestrear16(origen.muestras, origen.ancho, origen.alto, origen.canales, dim.ancho, dim.alto),
        width: dim.ancho, height: dim.alto
      };
    } else {
      const url = URL.createObjectURL(file);
      try {
        const imagen = await cargarImagen(url);
        const nw = imagen.naturalWidth || imagen.width;
        const nh = imagen.naturalHeight || imagen.height;
        if (nw <= anchoObjetivo) return null;
        dim = calcularDimensiones(nw, nh, anchoObjetivo);
        pixeles = reducirPixeles(imagen, dim.ancho, dim.alto, formato === 'jpg');
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (formato !== 'png' && !codecsListos) {
      throw new Error('Los codificadores JPG/WebP no se cargaron (revisá la carpeta js/vendor)');
    }
    const codificar = (px, opciones) => usarWorker
      ? slot.w.codificar(px, formato, opciones)
      : codificarPixeles(px, formato, opciones);

    // WebP lossy: ajustar la calidad de salida para acercarse a la estimación de la original.
    let blob;
    if (formato === 'webp' && !op.lossless && Number.isFinite(analisis.valores?.quality)) {
      blob = await codificarWebPIgualCalidad(pixeles, op, analisis.valores.quality, codificar);
    } else {
      blob = await codificar(pixeles, op);
    }

    // Los codificadores crean un archivo nuevo; se reincorporan los metadatos compatibles
    // del original, adaptando orientación y dimensiones EXIF al nuevo raster.
    return conservarMetadatos(blob, bytes, formato, dim.ancho, dim.alto, formato === 'png' && cab.prof === 16);
  }

  async function reducirConReintentos(file, anchoObjetivo, slot, alReintentar) {
    let ultimoError;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
      try {
        if (slot && slot.w.muerto && intento <= 3) {
          slot.w.terminar();
          try { slot.w = await crearTrabajador(); } catch (_) { /* se continúa en la página */ }
        }
        const usarWorker = !!slot && !slot.w.muerto && intento <= 3;
        return await reducirUna(file, anchoObjetivo, slot, usarWorker);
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

  /* ================================================================
     ZIP: las imágenes no reducidas también se incluyen
     ================================================================ */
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
    boton.disabled = true;
    textos.append(nombre, detalle);
    fila.append(textos, boton);
    lista.appendChild(fila);

    const parte = {
      nombreArchivo: `imagenes_reducidas_${anchoUsado}px_zip${numero}.zip`,
      zip: new JSZip(), blob: null, bytes: 0, cantidad: 0, descargado: false, detalle, boton
    };
    boton.addEventListener('click', async () => {
      boton.disabled = true;
      try {
        if (!parte.blob) { await cerrarParte(parte); return; }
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

  async function cerrarParte(parte) {
    parte.boton.disabled = true;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
      try {
        describirParte(parte, intento > 1
          ? ` · armando el .zip (intento ${intento} de ${MAX_INTENTOS})...`
          : ' · armando el .zip...');
        parte.blob = await parte.zip.generateAsync({ type: 'blob' });
        parte.zip = null;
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

  async function reducirYEmpaquetar(aProcesar, anchoObjetivo, modoRapido, maximoWorkers) {
    const total = aProcesar.length;
    const fallos = [];
    let reducidas = 0;
    let sinCambios = 0;
    let hechas = 0;
    let pool = null;
    let parte = null;
    let aviso = '';

    const aReducir = aProcesar.filter(it => it.soportado && it.ancho > anchoObjetivo).length;
    if (modoRapido && aReducir > 1) {
      estado.textContent = 'Iniciando modo rápido...';
      try { pool = await crearPool(aReducir, maximoWorkers); }
      catch (error) {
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
        // Si ya está dentro del ancho, es animada, no compatible o no se pudieron leer sus datos,
        // se conserva el archivo original y también se agrega al ZIP.
        if (!item.soportado || !item.ancho || item.ancho <= anchoObjetivo) {
          resultado = { blob: item.file, igual: true };
        } else {
          const blob = await reducirConReintentos(item.file, anchoObjetivo, slot, avisarReintento);
          resultado = blob ? { blob, igual: false } : { blob: item.file, igual: true };
        }
      } catch (error) {
        console.error('Error procesando:', item.file.name, error);
        // Ante un fallo de conversión se incluye el original, no se pierde la imagen.
        resultado = { blob: item.file, igual: true, error };
        fallos.push(item);
      }
      hechas++;
      estado.textContent = `${aviso}Procesando ${hechas} de ${total}... (zips: ${partes.length})`;
      return resultado;
    }

    async function procesarLote(lote) {
      const resultados = new Array(lote.length);
      if (!pool) {
        for (let k = 0; k < lote.length; k++) {
          resultados[k] = await intentar(lote[k], null);
          await pausa(0);
        }
        return resultados;
      }
      let siguiente = 0;
      async function bucle(slot) {
        while (true) {
          const k = siguiente++;
          if (k >= lote.length) return;
          resultados[k] = await intentar(lote[k], slot);
        }
      }
      await Promise.all(pool.map(bucle));
      return resultados;
    }

    const tamanoLote = pool ? pool.length * 4 : 1;
    try {
      for (let desde = 0; desde < total; desde += tamanoLote) {
        const lote = aProcesar.slice(desde, desde + tamanoLote);
        const resultados = await procesarLote(lote);
        for (let k = 0; k < lote.length; k++) {
          const r = resultados[k];
          if (!r.blob) continue;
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
    return { fallos, reducidas, sinCambios, aviso };
  }

  function bloquear(bloqueado) {
    input.disabled = bloqueado;
    cajaCalidades.querySelectorAll('input').forEach(r => { r.disabled = bloqueado; });
    btn.disabled = bloqueado || items.length === 0 || !anchoElegido();
    btnReintentar.disabled = bloqueado;
  }

  async function correr(aProcesar, anchoObjetivo) {
    ocupado = true;
    conversionesActivas++;
    chkBloquear.disabled = true;
    chkRapido.disabled = true;
    sincronizarMaxWorkers();
    bloquear(true);

    try {
      const modoRapido = chkRapido.checked && aProcesar.filter(it => it.soportado && it.ancho > anchoObjetivo).length > 1 && typeof Worker !== 'undefined';
      const maximoWorkers = leerMaximoWorkers();
      const { fallos, reducidas, sinCambios, aviso } = await reducirYEmpaquetar(aProcesar, anchoObjetivo, modoRapido, maximoWorkers);
      fallidas = fallos;
      btnReintentar.hidden = fallidas.length === 0;

      let mensaje = `${aviso}Listo: ${reducidas} reducida(s) y ${sinCambios} sin cambios; todas las imágenes se incluyeron en ${partes.length} ZIP(s).`;
      if (fallidas.length) mensaje += ` ${fallidas.length} no se pudieron reducir y se incluyeron originales; podés reintentar.`;
      const sinArmar = partes.filter(p => !p.blob).length;
      if (sinArmar) mensaje += ` ${sinArmar} ZIP(s) no se pudieron armar: usá "Reintentar armado".`;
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

  /* ================================================================
     Eventos
     ================================================================ */
  input.addEventListener('change', async () => {
    if (ocupado) return;
    const elegidas = Array.from(input.files);
    if (elegidas.length === 0) return;

    ocupado = true;
    items = [];
    fallidas = [];
    btnReintentar.hidden = true;
    zonaCalidades.hidden = true;
    contador.textContent = 'Imágenes seleccionadas: 0';
    bloquear(true);
    const ilegibles = [];

    try {
      for (let i = 0; i < elegidas.length; i++) {
        estado.textContent = `Leyendo dimensiones... ${i + 1} de ${elegidas.length}`;
        try {
          items.push(await leerImagen(elegidas[i]));
        } catch (error) {
          console.error('No se pudo leer:', elegidas[i].name, error);
          // Se conserva igualmente en la lista para añadir el original al ZIP.
          items.push({ file: elegidas[i], ancho: 0, alto: 0, formatoId: null, soportado: false, razon: 'no se pudo leer' });
          ilegibles.push(elegidas[i].name);
        }
        if (i % 10 === 9) await pausa(0);
      }

      contador.textContent = `Imágenes seleccionadas: ${items.length}`;
      estado.textContent = ilegibles.length
        ? `${ilegibles.length} archivo(s) no se pudieron analizar; se conservarán sin cambios en el ZIP.`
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
    const px = anchoElegido();
    if (!px) {
      estado.textContent = 'Elegí un ancho de destino.';
      return;
    }
    if (partes.some(p => !p.descargado) &&
        !confirm('Hay ZIP de la reducción anterior que no descargaste. Si continuás, se reemplazarán. ¿Seguir?')) return;
    limpiarLista();
    anchoUsado = px;
    await correr(items.slice(), px);
  });

  btnReintentar.addEventListener('click', async () => {
    if (ocupado || fallidas.length === 0) return;
    await correr(fallidas.slice(), anchoUsado);
  });
})();