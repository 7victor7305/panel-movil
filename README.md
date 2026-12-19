# Panel Móvil

**Usa tu móvil como mando de tu ordenador Windows.** Abre programas, carpetas y webs con un toque, controla la música, mira y maneja la pantalla, y pídeselo a un asistente con la voz: desde el sofá por la WiFi de casa o, si quieres, desde fuera.

[![Descargar para Windows](https://img.shields.io/badge/Descargar-Windows-0a1030?style=for-the-badge&logo=windows)](https://github.com/7victor7305/panel-movil/releases/latest/download/PanelMovil-Setup.exe)
[![Descargar para Android](https://img.shields.io/badge/Descargar-Android-ff5c4d?style=for-the-badge&logo=android&logoColor=white)](https://github.com/7victor7305/panel-movil/releases/latest/download/PanelMovil.apk)

Web: **https://7victor7305.github.io/panel-movil/** · Todas las versiones: [Releases](https://github.com/7victor7305/panel-movil/releases).

## Qué hace

- **Accesos rápidos**: botones grandes para abrir carpetas, programas, páginas web o archivos del ordenador. Se crean, se cambian, se reordenan y se quitan desde el propio móvil o desde la ventana del ordenador: es la misma lista y los cambios llegan al momento.
- **Música**: lo que suena (Spotify, YouTube, cualquier reproductor) con carátula, pausa, anterior, siguiente, posición, volumen del ordenador y volumen de la app que suena.
- **Vincular en un momento**: en el ordenador pulsas «Vincular móvil» y eliges un **código QR** o un **enlace** para enviarte por WhatsApp o por correo.
- **Varios ordenadores** en el mismo móvil («Mis ordenadores»).
- **Si el ordenador cambia de dirección** en la WiFi, la app lo vuelve a encontrar sola.
- **En casa, sin cuentas ni internet**: el móvil habla directamente con el ordenador dentro de tu red.
- **Fuera de casa, si quieres**: con la app de Android y una cuenta gratuita, también con datos móviles (ver abajo). En el panel, una píldora dice siempre por dónde va (WiFi o internet) y deja elegir: Automático, Solo WiFi o Solo internet.
- **Pantalla**: ver en el móvil, casi en directo, la pantalla del ordenador. Zoom con dos dedos, pausa, calidad, elegir pantalla y pantalla completa en horizontal. Mientras alguien mira, el ordenador lo dice con un botón «Cortar».
- **Controlar el ordenador** (apagado de serie): ratón con el dedo y teclado del móvil, por la WiFi y, con un PIN, también desde fuera de casa. Siempre se ve un marco amarillo en el ordenador y se corta con Ctrl+Alt+Fin.
- **Asistente de IA**: pregúntale cómo se usa la app o pídele «hazme un botón para…» o «una rutina para cuando llegue a casa». Te enseña lo que propone y no guarda nada sin tu «Guardar». Gratis con Ollama (en tu ordenador) o Google Gemini.
- **Hablarle**: toca el micro (o el widget de la pantalla de inicio) y di, por ejemplo, «Panel, inicia la rutina Valorant». El reconocimiento de voz se hace en el móvil.
- **Rutinas**: botones que hacen varios pasos seguidos (por ejemplo, abrir un juego y pulsar «Jugar») y te preguntan en el móvil cuando hace falta. Se crean en la ventana del ordenador; también pueden proponerse solas al abrir un programa (siempre con tu «Sí»).
- **Pegatinas NFC**: graba un acceso o una rutina en una pegatina y lánzalo acercando el móvil (app de Android).

## Instalar

### 1. En el ordenador (Windows 10 u 11)

1. Descarga **[PanelMovil-Setup.exe](https://github.com/7victor7305/panel-movil/releases/latest/download/PanelMovil-Setup.exe)** y ábrelo.
2. Windows puede avisar con «Windows protegió su PC»: la app no está firmada con un certificado de pago. Pulsa **Más información › Ejecutar de todas formas**.
3. Sigue el asistente. Puedes elegir que arranque con Windows.

Panel Móvil se queda junto al reloj (icono en la bandeja). Desde ahí se abre su ventana o se cierra.

### 2. En el móvil (Android 8 o más nuevo)

Lo más fácil es hacerlo desde el propio ordenador (paso 3): el enlace de vincular te deja descargar la app desde él, sin internet.

También puedes descargar **[PanelMovil.apk](https://github.com/7victor7305/panel-movil/releases/latest/download/PanelMovil.apk)** directamente en el móvil. Al abrirlo:

- Si el móvil lo pide, pulsa **Ajustes** y activa **«Permitir de esta fuente»**.
- Si sale un aviso de Play Protect: **Más detalles › Instalar de todas formas** (sale porque la app no viene de Google Play).

¿iPhone? No hay app, pero funciona desde el navegador: elige «Usar en el navegador» al abrir el enlace.

### 3. Vincular el móvil

1. Móvil y ordenador, **en la misma WiFi** (el ordenador puede ir por cable al mismo router).
2. En la ventana de Panel Móvil del ordenador, pulsa **«Vincular móvil»**.
3. Elige:
   - **Código QR**: apúntalo con la cámara del móvil, o desde la app con «Escanear el código».
   - **Enlace**: envíatelo por WhatsApp o correo y ábrelo en el móvil.
4. Si tienes la app, se abre y queda vinculada. Si no, la página te guía para instalarla y terminar.

El código sirve una sola vez y caduca a los 15 minutos.

## Si el móvil no conecta

- Comprueba que los dos están en la **misma red** (una WiFi de invitados suele estar separada).
- En Windows, la red de casa debe ser **privada** (Configuración › Red e Internet › Propiedades).
- Si usas una **VPN** en el ordenador, desconéctala o activa en ella «Permitir conexiones LAN».
- El instalador ya abre el cortafuegos de Windows para Panel Móvil, solo en redes privadas.

## Usar Panel Móvil fuera de casa

Con la app de Android también puedes usar tu ordenador **con los datos del móvil o desde cualquier WiFi**. Viene apagado: solo se activa si tú quieres.

**Qué hace falta**
- La app de Android, ya **vinculada con el QR en casa** (una sola vez).
- Una cuenta gratuita de Panel Móvil (correo y contraseña), la misma en el ordenador y en el móvil.
- El ordenador encendido, con Panel Móvil abierto.

**Cómo se activa**
1. En la ventana del ordenador, pestaña **«Cuenta»**: pulsa **«Conectar por internet»**: te pide entrar en tu cuenta (o crearla) y se conecta solo. Para dejar de usarlo, **«Desconectar de internet»**.
2. En la app: **Mis ordenadores › Fuera de casa › Iniciar sesión** con el mismo correo.
3. Listo. Sin WiFi de casa, la app se conecta sola por internet («Conectado por internet»); al volver a casa, vuelve sola a la WiFi.

Desde la cuenta también puedes **cambiar la contraseña**, recuperarla con **«He olvidado mi contraseña»** (llega un código de 6 cifras por correo) y **borrar la cuenta** con todos sus ordenadores.

**Seguridad: dos candados**
1. **La cuenta.** Tu ordenador tiene un canal privado en el servidor de cuentas ([Supabase](https://supabase.com)) en el que solo puede entrar quien haya iniciado sesión con tu cuenta.
2. **La clave del QR.** Aunque alguien entrara en tu cuenta, no podría hacer nada: cada orden va **cifrada y firmada** con la clave que el móvil recibió al vincularse en casa, con su hora y un número que no se repite. El ordenador ignora cualquier orden que no venga de un móvil vinculado, que esté cambiada o que sea repetida.

**Qué datos guarda Supabase**
- Tu **correo** (y la contraseña, cifrada por Supabase).
- Por cada ordenador: un identificador, su **nombre** y la **última conexión**.

Nada más. Las órdenes y respuestas (accesos, música, carpetas) **solo pasan** por allí, cifradas, y no se guardan. En el ordenador, la contraseña no se guarda: solo la sesión, cifrada por Windows.

## Ver la pantalla

En la app, toca **Pantalla**. Por la WiFi se ve casi en directo; por internet, a saltos (una imagen cada 1-2 segundos) y solo si en el ordenador enciendes **«Permitir ver la pantalla por internet»** (pestaña «Móviles», apagado de serie). Por internet se corta sola a los 10 minutos sin tocar el móvil.

Solo se captura la pantalla mientras algún móvil está en esa sección; al salir, bloquear el móvil o cortarse la conexión, se para al momento. Mientras alguien mira, la ventana del ordenador y el icono junto al reloj lo dicen, con un botón **«Cortar»**.

## Controlar el ordenador desde el móvil

Desde «Pantalla» puedes **manejar el ordenador**: ratón con el dedo y el teclado del móvil. Viene **apagado** y hacen falta tres cosas a la vez:

**Cómo se activa**
1. En la ventana del ordenador, pestaña **«Móviles»**: enciende **«Permitir controlar este ordenador desde el móvil»**.
2. En el mismo sitio, marca **«Puede controlar»** en el móvil que quieras (cada móvil por separado).
3. En el móvil, abre **Pantalla** y toca **«Controlar»**.

**Cómo se usa**: tocar = clic; deslizar = mover el ratón; mantener medio segundo y soltar = clic derecho, y mantener y mover = arrastrar; dos dedos juntos arriba/abajo = rueda; separar dos dedos = zoom en el móvil. Hay botones de clic derecho, rueda, zoom del ordenador, modo touchpad y un teclado con atajos (Copiar, Pegar, Deshacer, Alt+Tab, Escritorio…).

**Fuera de casa**: hace falta además encender **«Permitir controlar desde fuera de casa»** y poner un **PIN de control** de 6 cifras en el ordenador. El móvil lo pide cada vez que empieza a controlar por internet. El PIN no se guarda en ningún sitio (ni viaja: el móvil solo demuestra que lo sabe) y con 5 fallos ese móvil queda bloqueado 15 minutos. Por internet va a saltos, se corta a los 3 minutos sin tocar y como mucho dura 30 minutos seguidos (luego, PIN otra vez). Si quieres, también puedes pedir el PIN por la WiFi.

**Siempre lo ves y lo cortas**
- Mientras alguien controla, el ordenador enseña un **marco amarillo** alrededor de la pantalla y un cartel «Controlado desde…» con el botón **«Cortar»**, y la ventana y el icono junto al reloj lo dicen.
- **Ctrl+Alt+Fin** en el teclado del ordenador corta al momento el control y la vista de todos los móviles.
- Si tocas el ratón o el teclado del ordenador, el móvil se pausa 3 segundos.
- También se corta al salir de «Pantalla», bloquear el móvil, perder la conexión, quitar cualquiera de los permisos, desvincular el móvil o pasar 5 minutos sin tocar.

**Lo que no se puede (ni se intenta)**: el aviso de permisos de administrador de Windows, la pantalla de bloqueo y Ctrl+Alt+Supr (Windows no deja a ningún programa normal tocarlos); las ventanas abiertas «como administrador» tampoco aceptan clics desde el móvil. Ni la voz ni el asistente pueden activar el control. El registro del ordenador apunta quién controló y cuánto rato, pero nunca lo que escribes ni dónde tocas.

## Asistente de IA

En la app, toca **Asistente** (y en el ordenador, la pestaña «Asistente»). Puedes preguntarle cómo se usa Panel Móvil, cosas generales, o pedirle que **cree o cambie accesos y rutinas**: «un botón para abrir Spotify», «una rutina para cuando llegue a casa que abra Spotify y ponga el volumen al 40 %», «a la rutina Estudiar quítale la Wikipedia».

**Nunca guarda, cambia ni ejecuta nada por su cuenta.** Te enseña lo que propone (los pasos en sencillo; si es un cambio, lo nuevo en verde y lo quitado tachado) con **Guardar / Cambiar algo / No**. Lo que propone pasa por la misma comprobación que lo que haces a mano, y no puede inventarse rutas de programas: si duda, te pregunta. Las rutinas que pidas desde el móvil quedan **«Pendientes de aprobar»** en la pestaña «Accesos» del ordenador. Guarda tus últimas 20 conversaciones en el ordenador, con «Borrar historial».

**Proveedores** (se elige en la pestaña «Asistente» del ordenador):

| | Ollama | Google Gemini |
|---|---|---|
| Dónde piensa | En **tu ordenador** | En los servidores de Google |
| Cuánto cuesta | Gratis | Gratis, con un límite al día |
| Qué ve | Tus accesos, rutinas, nombres de tus apps y carpetas | Lo mínimo: lo que escribes, nombres de accesos y rutinas, solo las apps que encajan con lo que pides y las carpetas por su nombre (sin rutas con tu usuario) |
| Privacidad | Nada sale de tu ordenador | En el plan gratis, **Google puede usar lo que escribas para mejorar sus productos**: no escribas datos personales |
| Necesita | Unos 3 GB de disco y, mejor, una tarjeta gráfica | Internet y una clave gratis |

- **Ollama**: instálalo desde [ollama.com](https://ollama.com) (sin permisos de administrador), y en la pestaña «Asistente» pulsa **«Abrir Ollama»** y **«Descargar modelo»** (`qwen3:4b`, 2,5 GB, con barra de progreso). Si tu tarjeta gráfica va justa, marca «No usar la tarjeta gráfica» (irá más lento).
- **Gemini**: entra en [aistudio.google.com](https://aistudio.google.com) con tu cuenta de Google, **Get API key › Create API key**, cópiala y pégala en la pestaña «Asistente» › **Guardar**, y pulsa **«Probar»**. Si llegas al límite gratis del día, te lo dice: mañana vuelve a funcionar, o cambia a Ollama.
- No se incluye ningún proveedor de pago.

**Qué no ve nunca**: el contenido de tus archivos, tu pantalla, tus contraseñas, tu cuenta de Panel Móvil ni la clave de Gemini (que se guarda cifrada por Windows en el ordenador y nunca va al móvil). El asistente no puede controlar el ratón ni el teclado ni lanzar programas por sí mismo. Hay un límite de preguntas por minuto y de largo de cada mensaje (se cambian en la pestaña).

### Hablarle (app de Android)

Toca el **micro** (en el panel o en «Asistente») o el **widget «Hablar»** de la pantalla de inicio (mantén pulsado un hueco › Widgets › Panel Móvil; o mantén pulsado el icono de la app › «Hablar con…») y di, por ejemplo: «Panel, inicia la rutina Valorant», «abre Documentos», «para la música», «pon el volumen al 40», o cualquier pregunta para el asistente.

- El micro **solo escucha cuando lo tocas** y se apaga solo al callarte (o a los 10 segundos). Nunca escucha en segundo plano.
- La voz se convierte en texto **en el móvil**. Si descargas el español sin conexión (Ajustes › Google › Idiomas y voz › Reconocimiento sin conexión), no sale nada a internet; si no, lo procesa Google (la app te avisa una vez). El audio nunca llega a Panel Móvil ni se guarda: al ordenador solo va la orden.
- Antes de hacer nada enseña lo que ha entendido y cuenta 3 segundos con **«Cancelar»**; las rutinas delicadas piden siempre tu «Sí».
- **No se puede por voz**: controlar el ordenador, ver la pantalla, el PIN, cambiar ajustes, emparejar ni borrar nada.
- En los ajustes de voz eliges el nombre del asistente (de serie «Panel»), el idioma, si responde en voz alta y si usa la cuenta atrás. En el navegador no hay micro.

## Rutinas

En la ventana del ordenador, pestaña **«Accesos» › «Nueva rutina»**: un nombre, un icono y una lista de pasos (hasta 20). Hay plantillas («Valorant», «Modo estudio») que se copian y se pueden cambiar, y un botón **«Probar»**. En el móvil salen en la cuadrícula con la marca «▸ N pasos»; al tocarlas, una tarjeta abajo enseña el paso que va, sus preguntas con botones grandes y **«Parar»**.

**Pasos que existen** (y ninguno más): abrir un programa (con argumentos fijos opcionales), carpeta, web o archivo; esperar a una ventana o a un programa; preguntar o avisar en el móvil; esperar unos segundos; música (pausar, seguir, volumen); pulsar un botón de una ventana por su nombre; clic en un punto de una ventana; y unas teclas de una lista cerrada (sin letras: no se puede escribir texto).

**Lo que nunca hacen**: escribir órdenes de consola o scripts, borrar, mover o cambiar archivos, tocar el registro, cerrar programas, descargar cosas ni saltarse avisos de seguridad de Windows. Si un programa pide permiso de administrador, el móvil te avisa para que lo aceptes en el ordenador. Las rutinas solo se crean en el ordenador: el móvil las lanza, contesta y puede pararlas.

**Proponérmela al abrir un programa**: en el editor puedes elegir un programa; cuando arranque, los móviles conectados preguntan «Se ha abierto … ¿Quieres que haga la rutina?» (Sí / Ahora no / No volver a preguntar hoy). Nunca se ejecuta sola.

**Rutinas delicadas**: marca la casilla «Rutina delicada» en el editor y, antes de empezar, el móvil preguntará «¿Seguro?», la lances como la lances (botón o pegatina NFC). Sin tu «Sí» no se hace nada.

## Pegatinas NFC

Con la app de Android puedes grabar un acceso o una rutina en una pegatina NFC (NTAG213, NTAG215 o NTAG216) y lanzarla acercando el móvil desbloqueado: en Accesos, **Editar**, toca el botón y pulsa **«Grabar en pegatina NFC»**. Si es una rutina, sus preguntas salen en el móvil como siempre.

La pegatina solo guarda el enlace `panelmovil://ejecutar?id=…` con el número del acceso: ninguna clave. La orden sale del móvil vinculado por la conexión protegida con su clave, como cualquier otra, así que una pegatina en manos de otro móvil no hace nada. Si el móvil no está vinculado o el ordenador no contesta, te avisa y no hace nada. Si tu móvil no tiene NFC o está apagado, te lo dice y te deja copiar el enlace.

## Seguridad

- Desde el móvil solo se puede **abrir** lo que hayas guardado como acceso: nunca borrar ni modificar archivos.
- Cada móvil tiene su propia clave. Al vincularlo, ni el código del QR ni la clave pasan por la WiFi a la vista: la clave viaja cifrada con el código, que solo tiene quien ve el QR. Después, móvil y ordenador se demuestran mutuamente que la conocen.
- Por la WiFi, **cada orden del móvil va firmada** con una clave nueva para cada conexión y un número que no se repite: nadie puede colar, cambiar ni repetir órdenes aunque esté en tu misma red.
- Puedes desvincular cualquier móvil desde la ventana del ordenador.
- En la WiFi la conexión no va cifrada: alguien en la misma red podría **ver** lo que pasa (por ejemplo, las imágenes de «Pantalla»), aunque no mandar órdenes. Está pensada para la red de tu casa; en una WiFi pública, usa la app con **«Solo por internet»**, donde todo va cifrado (ver arriba).

## Para desarrolladores

Servidor en Node.js (`server.js`, carpeta `lib/`), web del móvil en `public/` y ventana del ordenador en `pc/`. La app de Android es la misma web dentro de [Capacitor](https://capacitorjs.com/) (`android/`).

```bash
npm install
npm start            # o doble clic en INICIAR.bat; abre http://localhost:3000/pc/
```

Fabricar:

| Orden | Qué hace | Necesita |
|---|---|---|
| `npm run build:apk` | `dist/PanelMovil-<versión>.apk` | JDK 21 o más nuevo y Android SDK (`ANDROID_HOME`) con la plataforma 37 |
| `npm run build:win` | `dist/PanelMovil-Setup-<versión>.exe` (lleva dentro el APK si ya existe) | Node.js 25 o más nuevo e [Inno Setup 6](https://jrsoftware.org/isinfo.php) |
| `npm run icons` | Iconos de la web, de Windows y de Android | — |

El APK se firma con la llave indicada en `android/keystore.properties` (nunca va a Git) o en las variables `PANEL_KEYSTORE_FILE`, `PANEL_KEYSTORE_PASSWORD`, `PANEL_KEY_ALIAS` y `PANEL_KEY_PASSWORD`.

### Publicar una versión

En GitHub: **Releases › Draft a new release**, crea una etiqueta como `v0.4.0` y pulsa **Publish release**. La Action [Fabricar y publicar](.github/workflows/release.yml) fabrica el `.apk` y el `.exe` con ese número de versión y los añade a la versión, siempre con el mismo nombre, para que los enlaces de descarga de arriba apunten siempre a la última.

Necesita estos *secrets* en el repositorio (Settings › Secrets and variables › Actions): `ANDROID_KEYSTORE_BASE64` (la llave en base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` y `ANDROID_KEY_PASSWORD`.

## Licencia

[MIT](LICENSE). La letra Archivo y la librería jsQR tienen sus propias licencias, junto a sus archivos en `public/`.
