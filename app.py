import sys
import os
import base64
import threading
import uuid
import webview


def ruta_recurso(relativa):
    """Resuelve la ruta a index.html/css/js tanto en modo desarrollo como
    ya empaquetado con PyInstaller (--onedir)."""
    base = getattr(sys, "_MEIPASS", os.path.abspath("."))
    return os.path.join(base, relativa)


class Api:
    """Se expone a JS como window.pywebview.api. La ventana embebida no
    tiene gestor de descargas propio, así que el guardado de archivos
    se hace acá, en Python, con un diálogo nativo.

    El guardado es POR TROZOS (iniciar -> escribir_trozo x N -> finalizar):
    un .zip de cientos de MB no entra en un solo string base64 de JS.
    Cada guardado tiene su propio id y su propio archivo abierto, así
    dos guardados nunca comparten estado.

    IMPORTANTE: los atributos que empiezan con "_" NO se exponen a JS.
    Si la ventana se guardara en un atributo público, pywebview intentaría
    introspeccionarla y podría bloquear la interfaz."""

    def __init__(self):
        self._ventana = None
        self._candado = threading.Lock()
        self._guardados = {}  # id -> {"f": archivo abierto, "ruta": str}

    def iniciar_guardado(self, nombre_sugerido):
        try:
            ruta = self._ventana.create_file_dialog(
                webview.SAVE_DIALOG, save_filename=nombre_sugerido
            )
            if isinstance(ruta, (list, tuple)):
                ruta = ruta[0] if ruta else None
            if not ruta:
                return {"ok": False, "motivo": "cancelado"}
            archivo = open(ruta, "wb")
            id_guardado = uuid.uuid4().hex
            with self._candado:
                self._guardados[id_guardado] = {"f": archivo, "ruta": ruta}
            return {"ok": True, "id": id_guardado, "ruta": ruta}
        except Exception as e:
            return {"ok": False, "motivo": str(e)}

    def escribir_trozo(self, id_guardado, datos_base64):
        with self._candado:
            guardado = self._guardados.get(id_guardado)
        if guardado is None:
            return {"ok": False, "motivo": "guardado inexistente o ya cerrado"}
        if not isinstance(datos_base64, str):
            self._abortar(id_guardado)
            return {"ok": False, "motivo": "llegó un trozo vacío o inválido desde JS"}
        try:
            guardado["f"].write(base64.b64decode(datos_base64))
            return {"ok": True}
        except Exception as e:
            self._abortar(id_guardado)
            return {"ok": False, "motivo": str(e)}

    def finalizar_guardado(self, id_guardado):
        with self._candado:
            guardado = self._guardados.pop(id_guardado, None)
        if guardado is None:
            return {"ok": False, "motivo": "guardado inexistente o ya cerrado"}
        try:
            guardado["f"].close()
            return {"ok": True, "ruta": guardado["ruta"]}
        except Exception as e:
            return {"ok": False, "motivo": str(e)}

    def cancelar_guardado(self, id_guardado):
        self._abortar(id_guardado)
        return {"ok": True}

    def _abortar(self, id_guardado):
        """Cierra y BORRA el archivo a medio escribir (para no dejar un .zip de 0 bytes)."""
        with self._candado:
            guardado = self._guardados.pop(id_guardado, None)
        if guardado is None:
            return
        try:
            guardado["f"].close()
        except Exception:
            pass
        try:
            os.remove(guardado["ruta"])
        except Exception:
            pass


if __name__ == "__main__":
    api = Api()
    ventana = webview.create_window(
        "ConversorM",
        ruta_recurso("index.html"),
        width=900,
        height=850,
        min_size=(600, 600),
        js_api=api,
    )
    api._ventana = ventana
    webview.start(gui="edgechromium", http_server=True)