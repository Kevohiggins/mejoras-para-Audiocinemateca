# Mejoras para Audiocinemateca

Extensión no oficial para Chrome/Edge/Brave que suma atajos de teclado, Continuar viendo y reproducción automática al sitio [audiocinemateca.com](https://audiocinemateca.com), sin modificar su diseño original.

> Proyecto independiente y no oficial. No afiliado a Audiocinemateca.

## Funciones

- Atajos de teclado que se activan cuando el foco está dentro de un reproductor.
- Continuar viendo debajo de los menús principales. Muestra el último episodio de cada título (5 visibles con `Ver todos` / `Mostrar menos`), `Quitar` por título, `Exportar historial`, `Importar historial` (archivo `.json`) y `Limpiar historial`. Se guarda en almacenamiento local del navegador (migra automáticamente lo guardado anteriormente en `sync`).
- Auto-retomar: guarda el progreso por episodio; al abrir una película, serie, documental o cortometraje empezado, enfoca el último reproductor, salta al minuto guardado e intenta reproducir. Si reproducís o saltás a otro capítulo que también tenía marca guardada, lo retoma desde ahí.
- Reproducción automática: al terminar un capítulo en una serie, enfoca el siguiente y lo reproduce. Se puede activar o desactivar desde la barra Opciones de reproducción (en la misma página, debajo de Reproducción y descarga).
- Omitir silencios (desactivado por defecto): en la barra Opciones de reproducción. Si lo activás, hace peticiones parciales adicionales al servidor de Audiocinemateca (rango Range) sobre el mismo audio que estás reproduciendo para leer el primer fragmento (~256 KB) y los últimos (~3 MB), detectar silencios largos al inicio y al final y saltarlos. Si queda desactivado, no realiza ninguna petición extra.
- Temporizador de apagado: pausa automáticamente la reproducción pasados 15, 30, 45, 60 o 90 minutos, o al terminar el audio actual.
- Un solo reproductor a la vez: al reproducir un audio, pausa automáticamente cualquier otro que esté sonando en la misma página.
- Inicio de sesión automático (opcional): agrega la casilla `Recordar cuenta e iniciar sesión automáticamente` en el formulario de ingreso. Guarda usuario y contraseña localmente en el navegador (`chrome.storage.local`) y vuelve a iniciar sesión solo cuando se cierra. Se puede borrar en cualquier momento con `Olvidar cuenta`.

## Atajos

| Tecla | Acción |
| --- | --- |
| `Espacio` o `K` | Reproducir / Pausar |
| `←` / `→` | Retroceder / avanzar 5s (`Ctrl` + flecha: 30s, `Shift` + flecha: 1 min) |
| `J` / `L` | Retroceder / avanzar 10s |
| `Shift` + `N` / `Shift` + `P` | Siguiente / anterior episodio |
| `↑` / `↓` | Volumen +5% / -5% |
| `M` | Silenciar / Quitar silencio |
| `0`–`9` | Saltar al 0%–90% |

## Instalación

1. Descargá el repositorio (o el `.zip` desde GitHub) y descomprimilo.
2. Abrí `chrome://extensions` (o `edge://extensions`).
3. Activá Modo de desarrollador.
4. Hacé clic en Cargar descomprimida y elegí la carpeta `mejoras-para-Audiocinemateca-main` (la que contiene `manifest.json`).

## Notas sobre la reproducción automática

- Si no arranca solo al retomar (puede pasar en perfiles nuevos o en Edge o Brave), entrá en el botón de información  del sitio que está cerca de la barra de direcciones, andá a Configuración del sitio y cambiá Sonido o Reproducción automática a Permitir para `audiocinemateca.com`. Mientras tanto, el botón Reproducir queda enfocado para arrancar con `Espacio` o `Enter`. En Chrome suele habilitarse solo con el uso habitual del sitio.
- Antes de reportar que no pasa al siguiente capítulo, fijate si el audio realmente terminó: muchos episodios en Audiocinemateca tienen alrededor de un minuto de silencio al final antes de cortar, y el cambio automático recién se dispara cuando el archivo termina (salvo que actives Omitir silencios en Opciones de reproducción).