const MODULE_ID = "ship-wheel";

// --------------------------------------------------
// Основные настройки модуля
// --------------------------------------------------

// Минимальный и максимальный размер штурвала в пикселях.
const WHEEL_MIN_SIZE = 80;
const WHEEL_MAX_SIZE = 400;

// Как часто отправлять промежуточный угол другим игрокам.
// 75 мс — это примерно 13 обновлений в секунду. Между ними второй клиент
// дорисовывает движение самостоятельно, поэтому оно остаётся плавным.
const NETWORK_UPDATE_DELAY = 75;

// За какое примерное время удалённый токен догоняет полученный угол.
// Чем меньше число, тем резче реакция; чем больше — тем мягче движение.
const REMOTE_SMOOTHING_TIME = 100;

// Временная блокировка обновляется во время вращения. Если игрок отключился,
// она автоматически перестаёт действовать через указанное время.
const PILOT_LOCK_TIMEOUT = 10000;

// Промежуточные углы поворота передаются сообщениями через сокет модуля, а не
// изменением документа токена. Сообщение просто пересылается другим игрокам:
// в базу мира ничего не пишется, и у клиентов не срабатывают хуки updateToken
// Foundry, системы и других модулей. Раньше документ менялся ~13 раз в секунду
// всё время вращения, и это сильно роняло FPS. В документ теперь пишется только
// итоговый угол, когда штурвал остановился.
const SOCKET_NAME = `module.${MODULE_ID}`;

// Блокировку пилота нужно продлевать, пока длится вращение, иначе через
// PILOT_LOCK_TIMEOUT её мог бы перехватить другой игрок. Продлеваем с запасом —
// раз в несколько секунд одним коротким обновлением документа.
const PILOT_LOCK_REFRESH_INTERVAL = 4000;

// Настройки инерции. Скорость измеряется в градусах в секунду.
// FRICTION отвечает за торможение, START — за минимальную скорость запуска,
// STOP — за скорость, при которой движение считается завершённым.
const INERTIA_FRICTION = 3.2;
const INERTIA_START_SPEED = 20;
const INERTIA_STOP_SPEED = 3;

// Настройки звука: один щелчок на SOUND_STEP пройденных градусов,
// ограничение частоты щелчков и диапазон случайной громкости.
const SOUND_STEP = 60;
const MIN_SOUND_INTERVAL = 60;
const SOUND_VOLUME_MIN = 0.05;
const SOUND_VOLUME_RANGE = 0.2;

// Настройки одометра. Пробег хранится в градусах во флаге пользователя,
// а в километры переводится только при показе. Поэтому смена диаметра
// штурвала в настройках пересчитывает весь накопленный путь задним числом.
// Сохраняем не чаще одного раза в ODOMETER_SAVE_DELAY мс во время вращения
// и обязательно — когда штурвал остановился.
const ODOMETER_FLAG = "odometer";
const ODOMETER_SAVE_DELAY = 3000;
const DEFAULT_WHEEL_DIAMETER = 1;

// Скины штурвала. Список лежит в отдельном JSON-файле, чтобы новый штурвал
// можно было добавить без правки кода: картинка, звук и одна запись в файле.
// Пути в нём указываются от корня модуля. Звук необязателен: если его нет,
// играет стандартный щелчок.
const SKINS_FILE = `modules/${MODULE_ID}/assets/skins/skins.json`;
const DEFAULT_SKIN_ID = "classic";
const DEFAULT_SKIN_IMAGE = "assets/wheel.webp";
const DEFAULT_SKIN_SOUND = "assets/sounds/wheel1.mp3";

// --------------------------------------------------
// Ссылки на HTML-элементы штурвала
// --------------------------------------------------

// wheelElement — общий контейнер.
// wheelBodyElement — видимая вращающаяся картинка.
// handleElement — прозрачная область в центре для перемещения.
let wheelElement = null;
let wheelBodyElement = null;
let handleElement = null;

// Текущее положение, размер и угол картинки штурвала.
// Эти значения не сбрасываются при закрытии, поэтому повторно открытый
// штурвал появляется там же и того же размера.
let wheelSize = 180;
let wheelX = 100;
let wheelY = 100;
let wheelRotation = 0;
let wheelVelocity = 0;

// --------------------------------------------------
// Состояние текущего действия указателя
// --------------------------------------------------

// interactionMode принимает "rotate", "drag", "resize" или null.
// activePointerId не позволяет второму пальцу/указателю вмешаться в действие.
let interactionMode = null;
let activePointerId = null;

// Токен фиксируется в момент захвата. Даже если выделение изменится во время
// вращения, штурвал продолжит управлять именно этим токеном.
let activeToken = null;
let activeTokenRotation = null;

// Последний угол указателя и время движения нужны для расчёта дельты и скорости.
let lastAngle = null;
let lastMoveTime = null;

// Смещение между указателем и левым верхним углом штурвала при перемещении.
let offsetX = 0;
let offsetY = 0;

// --------------------------------------------------
// Состояние инерции
// --------------------------------------------------

// requestAnimationFrame возвращает идентификатор кадра. По нему анимацию
// можно отменить, например когда пользователь снова хватает штурвал.
let inertiaFrame = null;

// Номер запланированного кадра для поворота картинки штурвала.
// Мышь присылает события чаще, чем рисуются кадры, а холст Foundry на каждое
// событие мыши измеряет своё положение на экране. Если между этими замерами
// менять стиль картинки, браузер вынужден каждый раз пересчитывать стили всей
// страницы — а в Foundry это дорого. Поэтому на событии мыши только
// запоминаем угол, а картинку поворачиваем один раз за кадр, перед отрисовкой.
let wheelTransformFrame = null;
let inertiaToken = null;
let inertiaTokenRotation = null;
let inertiaLastTime = null;

// --------------------------------------------------
// Звук, сеть и удалённая анимация
// --------------------------------------------------

let soundTemplate = null;

// Готовые аудиоэлементы для щелчков. Раньше на каждый щелчок создавался новый
// элемент; теперь берём свободный из пула и создаём новый, только если все
// заняты. Пул пересоздаётся при смене скина.
let soundPool = [];

// Центр штурвала на экране, запомненный в момент захвата. Во время вращения
// штурвал не двигается, а измерять его на каждое движение мыши дорого:
// браузеру приходится пересчитывать раскладку страницы.
let rotationCenter = null;

// Номер запланированного кадра для обновления таблички и журнала.
// Мышь присылает события чаще, чем обновляется экран (у игровых мышей — до
// 1000 раз в секунду), поэтому текст перерисовываем не чаще раза за кадр.
let odometerRenderFrame = null;

// Форматтеры чисел по ключу «язык|знаки после запятой». Intl.NumberFormat
// создавать дорого, а нужно их всего несколько штук.
const numberFormatters = new Map();

// Журнал, нарисованный в прошлый раз: порядок игроков и ячейки с пробегом.
// Пока порядок тот же, меняем только текст пробега и не пересобираем журнал.
let leaderboardOrder = null;
let leaderboardDistanceCells = [];
let soundAccumulator = 0;
let lastSoundTime = 0;

// --------------------------------------------------
// Одометр: личный пробег штурвала каждого игрока
// --------------------------------------------------

// odometerElement — латунная табличка под штурвалом с собственным пробегом.
// leaderboardElement — раскрывающийся по клику список всех рулевых.
let odometerElement = null;
// Цифры пробега рисуются на холсте, а не текстом. Изменение текста на
// странице заставляет браузер пересчитывать стили всей страницы Foundry, и
// при обновлении каждый кадр это роняло FPS в разы. Рисование на холсте —
// это только пиксели: структура страницы не меняется.
let odometerCanvas = null;
// Что сейчас нарисовано на холсте — чтобы не перерисовывать то же самое.
let odometerCanvasText = null;
let leaderboardElement = null;

// Путь проходит три стадии: unsaved — накручено, но ещё не отправлено;
// saving — отправлено, ждём подтверждения Foundry; затем значение уже лежит
// во флаге пользователя. Показываем сумму всех трёх, чтобы цифры не
// «проваливались» назад, пока запрос в пути.
let unsavedOdometerDegrees = 0;
let savingOdometerDegrees = 0;
let odometerSaveInFlight = false;
let lastOdometerSave = 0;

// Ограничитель частоты сети и очередь обновлений документа токена.
let lastNetworkUpdate = 0;
// Когда блокировка пилота продлевалась в последний раз.
let lastPilotLockRefresh = 0;
let warnedNoToken = false;
let networkUpdateInFlight = false;
const pendingTokenUpdates = [];

// Каждое новое касание штурвала получает уникальный sessionId. Благодаря этому
// удалённый клиент не соединяет конец прошлого вращения с началом нового.
let rotationSessionId = null;
let rotationSessionCounter = 0;
let pilotLockConfirmed = false;
let pilotLockRequestSessionId = null;
let pendingLockCompletion = null;

// Для каждого удалённо вращаемого токена храним текущий и целевой угол.
const remoteRotations = new Map();
let remoteAnimationFrame = null;

Hooks.once("init", () => {
    // В настройках указываем ключи перевода, а не готовый текст. На этапе init
    // файлы перевода ещё могут быть не загружены, а окно настроек Foundry само
    // переводит name, hint и choices в момент показа.

    // Диаметр общий для всего мира, поэтому соревнование честное: у всех
    // игроков градусы переводятся в километры по одной и той же формуле.
    game.settings.register(MODULE_ID, "wheelDiameter", {
        name: "SHIP_WHEEL.Settings.WheelDiameter.Name",
        hint: "SHIP_WHEEL.Settings.WheelDiameter.Hint",
        scope: "world",
        config: true,
        type: Number,
        range: { min: 0.3, max: 3, step: 0.1 },
        default: DEFAULT_WHEEL_DIAMETER,
        onChange: () => renderOdometer()
    });

    // Единицы — личная настройка каждого игрока (scope: "client"): это только
    // способ показа, сам пробег хранится в градусах и от неё не зависит.
    // По умолчанию модуль сам определяет систему по настройкам Foundry.
    game.settings.register(MODULE_ID, "unitSystem", {
        name: "SHIP_WHEEL.Settings.UnitSystem.Name",
        hint: "SHIP_WHEEL.Settings.UnitSystem.Hint",
        scope: "client",
        config: true,
        type: String,
        choices: {
            auto: "SHIP_WHEEL.Settings.UnitSystem.Auto",
            metric: "SHIP_WHEEL.Settings.UnitSystem.Metric",
            imperial: "SHIP_WHEEL.Settings.UnitSystem.Imperial"
        },
        default: "auto",
        onChange: () => renderOdometer()
    });

    // Выбранный скин штурвала. У каждого игрока свой (scope: "client"),
    // в общем окне настроек не показывается (config: false) — его меняют
    // через окно «Сменить штурвал» в судовом журнале.
    game.settings.register(MODULE_ID, "wheelSkin", {
        scope: "client",
        config: false,
        type: String,
        default: DEFAULT_SKIN_ID,
        onChange: () => applySkin()
    });

    // API для других модулей: game.modules.get("ship-wheel").api
    game.modules.get(MODULE_ID).api = api;
});

// Список скинов читаем один раз, когда игра готова. К моменту, когда игрок
// откроет штурвал, он уже будет загружен.
Hooks.once("ready", async () => {
    await loadSkins();

    // Сигнал другим модулям: API готов, список скинов уже загружен.
    Hooks.callAll("shipWheel.ready", api);
});

// Когда другой игрок сохраняет свой пробег, обновляем открытую таблицу лидеров.
Hooks.on("updateUser", (user, change) => {
    if (change.flags?.[MODULE_ID] !== undefined) renderOdometer();
});

// Промежуточный угол передаётся через флаг TokenDocument, а не через rotation.
// Поэтому Foundry не меняет mesh параллельно с нашим интерполятором и не
// возникает тикающего движения вперёд-назад. rotation сохраняется лишь в конце.
// Сокет слушаем, когда игра готова: game.socket появляется не сразу.
Hooks.once("ready", () => {
    game.socket.on(SOCKET_NAME, onSocketMessage);
});

function onSocketMessage(message) {
    if (message?.type !== "rotation") return;
    if (message.sceneId !== canvas.scene?.id) return;
    if (!Number.isFinite(message.rotation)) return;

    const token = canvas.tokens.get(message.tokenId);
    if (!token?.mesh) return;

    // Принимаем углы только от того, кто сейчас держит блокировку этого токена.
    // Запоздавшее сообщение от прошлого пилота не открутит токен назад.
    const lock = token.document.getFlag(MODULE_ID, "pilotLock");
    if (lock?.userId !== message.userId || lock?.sessionId !== message.sessionId) return;

    applyRemoteRotation(token, message.rotation, false, true, message.sessionId);
}

Hooks.on("updateToken", (document, change, options, userId) => {
    // При почти одновременном захвате оба клиента могут успеть отправить запрос.
    // Сервер применит их последовательно; клиент, увидевший чужую подтверждённую
    // блокировку, прекращает своё локальное вращение.
    const changedFlags = change.flags?.[MODULE_ID];
    const locallyControlledToken = activeToken ?? inertiaToken ?? pendingLockCompletion?.token;
    if (
        userId !== game.user.id &&
        locallyControlledToken?.id === document.id &&
        changedFlags?.pilotLock
    ) {
        const currentLock = document.getFlag(MODULE_ID, "pilotLock");
        if (isPilotLockActive(currentLock) && currentLock.userId !== game.user.id) {
            abortLocalRotationForPilotLock();
            ui.notifications.warn(t("Notifications.OtherPilot"));
        }
    }

    if (userId === game.user.id) return;
    if (document.parent?.id !== canvas.scene?.id) return;

    const token = canvas.tokens.get(document.id);
    if (!token?.mesh) return;

    const flagChange = change.flags?.[MODULE_ID];
    const moduleOptions = options?.[MODULE_ID];
    const hasLiveRotation = Number.isFinite(flagChange?.liveRotation);
    const hasFinalRotation = Number.isFinite(change.rotation);
    if (!hasLiveRotation && !hasFinalRotation) return;

    const rotation = hasLiveRotation
        ? flagChange.liveRotation
        : Number.isFinite(moduleOptions?.rotation)
            ? moduleOptions.rotation
            : change.rotation;
    const sessionId = flagChange?.sessionId ?? moduleOptions?.sessionId ?? null;

    applyRemoteRotation(
        token,
        rotation,
        hasFinalRotation,
        hasLiveRotation || Number.isFinite(moduleOptions?.rotation),
        sessionId
    );
});

Hooks.on("getSceneControlButtons", (controls) => {
    // Мгновенную кнопку добавляем в стандартную группу токенов. Отдельная
    // группа без активного инструмента может запутать состояние Scene Controls
    // и потребовать лишнего клика при переходе к измерениям или шаблонам.
    const tokenControls = controls.tokens;
    if (!tokenControls?.tools) return;

    tokenControls.tools[MODULE_ID] = {
        name: MODULE_ID,
        title: t("Controls.OpenWheel"),
        icon: "fas fa-dharmachakra",
        button: true,
        onClick: toggleWheel
    };
});

function toggleWheel() {
    // Повторное нажатие той же кнопки работает как переключатель: если
    // штурвал уже открыт — закрываем его, иначе создаём интерфейс.
    if (wheelElement) {
        closeWheel();
        return;
    }

    // Шаблон звука клонируется для каждого щелчка. Так несколько коротких
    // звуков могут накладываться друг на друга без обрыва предыдущего.
    // Звук щелчка берётся из выбранного скина (или стандартный, если у скина
    // своего звука нет).
    loadSkinSound();

    wheelElement = document.createElement("div");
    wheelBodyElement = document.createElement("div");
    handleElement = document.createElement("div");
    const resizeElement = document.createElement("div");

    // Object.assign позволяет задать сразу группу CSS-свойств элемента.
    Object.assign(wheelElement.style, {
        position: "fixed",
        left: `${wheelX}px`,
        top: `${wheelY}px`,
        width: `${wheelSize}px`,
        height: `${wheelSize}px`,
        touchAction: "none",
        userSelect: "none"
    });

    Object.assign(wheelBodyElement.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        backgroundImage: `url('${getSkinImagePath()}')`,
        backgroundSize: "contain",
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        transform: `rotate(${wheelRotation}deg)`,
        // Отдельный слой на видеокарте: при повороте браузер не перерисовывает
        // картинку, а только поворачивает готовую.
        willChange: "transform",
        cursor: "grab"
    });

    Object.assign(handleElement.style, {
        position: "absolute",
        left: "50%",
        top: "50%",
        transform: "translate(-50%, -50%)",
        width: `${wheelSize * 0.15}px`,
        height: `${wheelSize * 0.15}px`,
        borderRadius: "50%",
        background: "transparent",
        cursor: "move",
        touchAction: "none"
    });

    Object.assign(resizeElement.style, {
        position: "absolute",
        right: "4px",
        bottom: "4px",
        width: "12px",
        height: "12px",
        cursor: "nwse-resize",
        zIndex: "10",
        background: "transparent",
        borderRight: "2px solid rgba(210, 170, 90, 0.8)",
        borderBottom: "2px solid rgba(210, 170, 90, 0.8)",
        filter: "drop-shadow(0 0 2px black)",
        touchAction: "none"
    });

    // Табличка одометра висит под штурвалом. Она дочерний элемент контейнера,
    // поэтому перемещается вместе с ним без отдельной логики.
    odometerElement = document.createElement("div");
    Object.assign(odometerElement.style, {
        position: "absolute",
        top: "calc(100% + 4px)",
        left: "50%",
        transform: "translateX(-50%)",
        padding: "2px 8px",
        whiteSpace: "nowrap",
        fontFamily: "monospace",
        fontSize: `${getOdometerFontSize()}px`,
        color: "#f3dca2",
        background: "linear-gradient(#5a4220, #3a2a12)",
        border: "1px solid rgba(210, 170, 90, 0.8)",
        borderRadius: "4px",
        boxShadow: "0 0 4px black",
        cursor: "pointer"
    });
    odometerElement.title = t("Odometer.Tooltip");

    leaderboardElement = document.createElement("div");
    Object.assign(leaderboardElement.style, {
        position: "absolute",
        top: "calc(100% + 4px)",
        left: "50%",
        transform: "translateX(-50%)",
        minWidth: "100%",
        padding: "4px 8px",
        display: "none",
        fontFamily: "monospace",
        fontSize: "12px",
        color: "#f3dca2",
        background: "rgba(30, 22, 10, 0.95)",
        border: "1px solid rgba(210, 170, 90, 0.8)",
        borderRadius: "4px",
        boxShadow: "0 0 4px black"
    });

    // Клик по табличке раскрывает/скрывает таблицу. pointerdown гасим, чтобы
    // нажатие не воспринималось как начало какого-либо действия со штурвалом.
    odometerElement.addEventListener("pointerdown", (event) => event.stopPropagation());
    odometerElement.addEventListener("click", () => {
        const hidden = leaderboardElement.style.display === "none";
        leaderboardElement.style.display = hidden ? "block" : "none";
        renderOdometerNow();
    });

    // Холст для цифр. display: block убирает лишний отступ снизу, который
    // браузер оставляет у строчных элементов.
    odometerCanvas = document.createElement("canvas");
    odometerCanvas.style.display = "block";
    odometerCanvasText = null;

    odometerElement.append(odometerCanvas, leaderboardElement);

    // Сначала собираем структуру элементов, затем добавляем её на страницу.
    wheelElement.append(wheelBodyElement, handleElement, resizeElement, odometerElement);
    document.body.appendChild(wheelElement);
    renderOdometerNow();

    // Pointer Events одинаково работают с мышью, пером и сенсорным экраном.
    wheelBodyElement.addEventListener("pointerdown", beginRotation);
    handleElement.addEventListener("pointerdown", beginDragging);
    resizeElement.addEventListener("pointerdown", beginResizing);
}

function closeWheel() {
    // Перед удалением интерфейса сохраняем угол возможной инерции и корректно
    // заканчиваем активное действие пользователя.
    cancelInertia(true);
    finishInteraction(false);
    saveOdometer();
    wheelElement?.remove();
    wheelElement = null;
    wheelBodyElement = null;
    handleElement = null;
    odometerElement = null;
    odometerCanvas = null;
    odometerCanvasText = null;
    leaderboardElement = null;
    // Новый штурвал — новый журнал: старые ячейки больше не на странице.
    leaderboardOrder = null;
    leaderboardDistanceCells = [];
    soundTemplate = null;
    soundPool = [];
    soundAccumulator = 0;
    wheelVelocity = 0;
}

function beginRotation(event) {
    event.preventDefault();

    // Пока обрабатывается очень быстрый завершённый жест, не начинаем вторую
    // сессию поверх первой.
    if (pendingLockCompletion) return;

    // Если штурвал ещё крутился по инерции, фиксируем её результат до начала
    // новой независимой сессии вращения.
    cancelInertia(true);

    const token = canvas.tokens.controlled[0] ?? null;
    const sessionId = `${game.user.id}:${Date.now()}:${++rotationSessionCounter}`;

    // Если уже видим действующую чужую блокировку, запрос к серверу не нужен.
    if (token) {
        const existingLock = token.document.getFlag(MODULE_ID, "pilotLock");
        if (isPilotLockActive(existingLock) && existingLock.userId !== game.user.id) {
            ui.notifications.warn(t("Notifications.OtherPilot"));
            return;
        }
    }

    rotationSessionId = sessionId;
    pilotLockConfirmed = !token;
    pilotLockRequestSessionId = token ? sessionId : null;

    // Локальное действие начинается сразу. На медленном внешнем хостинге не
    // нужно держать указатель неподвижно, ожидая сетевой ответ.
    interactionMode = "rotate";
    activePointerId = event.pointerId;
    activeToken = token;
    // Берём фактический визуальный угол mesh. Документ может немного отставать,
    // если предыдущее финальное сетевое обновление ещё стоит в очереди.
    activeTokenRotation = activeToken?.mesh
        ? activeToken.mesh.rotation * 180 / Math.PI
        : activeToken?.document.rotation ?? null;
    if (activeToken) remoteRotations.delete(activeToken.id);
    wheelVelocity = 0;
    lastMoveTime = performance.now();

    if (!activeToken && !warnedNoToken) {
        ui.notifications.warn(t("Notifications.SelectToken"));
        warnedNoToken = true;
    } else if (activeToken) {
        warnedNoToken = false;
    }

    // atan2 возвращает угол луча от центра штурвала к указателю в радианах.
    rotationCenter = getWheelCenter();
    const { centerX, centerY } = rotationCenter;
    lastAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX);
    wheelBodyElement.style.cursor = "grabbing";
    // Захват указателя продолжает присылать события даже за границами элемента.
    wheelElement.setPointerCapture?.(event.pointerId);

    if (token) acquirePilotLockForRotation(token, sessionId);
}

async function acquirePilotLockForRotation(token, sessionId) {
    try {
        await token.document.update({
            [`flags.${MODULE_ID}.pilotLock`]: createPilotLock(sessionId)
        });
    } catch (error) {
        console.error(`${MODULE_ID} | Не удалось получить управление токеном`, error);
        handlePilotLockFailure(token, sessionId, false);
        return;
    }

    const confirmedLock = token.document.getFlag(MODULE_ID, "pilotLock");
    if (confirmedLock?.sessionId !== sessionId || confirmedLock.userId !== game.user.id) {
        handlePilotLockFailure(token, sessionId, true);
        return;
    }

    pilotLockConfirmed = true;
    // Блокировка только что создана со свежим сроком — продлевать пока не нужно.
    lastPilotLockRefresh = performance.now();
    if (pilotLockRequestSessionId === sessionId) pilotLockRequestSessionId = null;

    // Короткий жест мог закончиться до ответа сервера. В этом случае завершаем
    // его сейчас: либо запускаем инерцию, либо сохраняем итоговый угол.
    if (pendingLockCompletion?.sessionId === sessionId) {
        const completion = pendingLockCompletion;
        pendingLockCompletion = null;
        inertiaToken = completion.token;
        inertiaTokenRotation = completion.rotation;
        wheelVelocity = completion.velocity;
        rotationSessionId = sessionId;

        if (completion.allowInertia && Math.abs(wheelVelocity) >= INERTIA_START_SPEED) {
            startInertia();
        } else {
            wheelVelocity = 0;
            persistFinalRotation(completion.token, completion.rotation, sessionId);
            rotationSessionId = null;
        }
        return;
    }

    // Передаём актуальный угол, накопленный за время ожидания блокировки.
    if (activeToken === token && rotationSessionId === sessionId && activeTokenRotation !== null) {
        broadcastRotation(token, activeTokenRotation, false, sessionId);
    }
}

function handlePilotLockFailure(token, sessionId, occupiedByOtherPilot) {
    if (pilotLockRequestSessionId === sessionId) pilotLockRequestSessionId = null;

    if (activeToken === token && rotationSessionId === sessionId) {
        setTokenVisualRotation(token, token.document.rotation);
        abortLocalRotationForPilotLock();
    }

    if (pendingLockCompletion?.token === token && pendingLockCompletion.sessionId === sessionId) {
        pendingLockCompletion = null;
        rotationSessionId = null;
        setTokenVisualRotation(token, token.document.rotation);
    }

    ui.notifications.warn(
        occupiedByOtherPilot
            ? t("Notifications.OtherPilot")
            : t("Notifications.LockFailed")
    );
}

function beginDragging(event) {
    event.preventDefault();
    event.stopPropagation();
    cancelInertia(true);

    interactionMode = "drag";
    activePointerId = event.pointerId;
    offsetX = event.clientX - wheelElement.offsetLeft;
    offsetY = event.clientY - wheelElement.offsetTop;
    wheelElement.setPointerCapture?.(event.pointerId);
}

function beginResizing(event) {
    event.preventDefault();
    event.stopPropagation();
    cancelInertia(true);

    interactionMode = "resize";
    activePointerId = event.pointerId;
    wheelElement.setPointerCapture?.(event.pointerId);
}

document.addEventListener("pointermove", (event) => {
    // Глобальный обработчик направляет движение в функцию активного режима.
    if (!wheelElement || event.pointerId !== activePointerId) return;

    if (interactionMode === "resize") {
        resizeWheel(event);
    } else if (interactionMode === "rotate") {
        rotateWheel(event);
    } else if (interactionMode === "drag") {
        dragWheel(event);
    }
});

document.addEventListener("pointerup", (event) => {
    if (event.pointerId === activePointerId) finishInteraction(true);
});

document.addEventListener("pointercancel", (event) => {
    if (event.pointerId === activePointerId) finishInteraction(true);
});

window.addEventListener("blur", () => {
    finishInteraction(true);
});

// При изменении размера окна свободного места снизу может стать меньше.
window.addEventListener("resize", () => positionLeaderboard());

function resizeWheel(event) {
    const rect = wheelElement.getBoundingClientRect();

    // Берём большую из горизонтальной и вертикальной дельты, сохраняя квадрат.
    const requestedSize = Math.max(event.clientX - rect.left, event.clientY - rect.top);

    // Размер дополнительно ограничен свободным местом до краёв окна.
    const availableSize = Math.max(
        WHEEL_MIN_SIZE,
        Math.min(window.innerWidth - rect.left, window.innerHeight - rect.top)
    );

    wheelSize = clamp(requestedSize, WHEEL_MIN_SIZE, Math.min(WHEEL_MAX_SIZE, availableSize));
    wheelElement.style.width = `${wheelSize}px`;
    wheelElement.style.height = `${wheelSize}px`;
    handleElement.style.width = `${wheelSize * 0.15}px`;
    handleElement.style.height = `${wheelSize * 0.15}px`;
    odometerElement.style.fontSize = `${getOdometerFontSize()}px`;
    // Размер шрифта изменился — цифры нужно перерисовать.
    odometerCanvasText = null;
    renderOdometer();
    positionLeaderboard();
}

function rotateWheel(event) {
    const { centerX, centerY } = rotationCenter ?? getWheelCenter();
    const angle = Math.atan2(event.clientY - centerY, event.clientX - centerX);
    // Разница углов показывает, насколько повернулся указатель с прошлого
    // события. normalizeRadians исправляет скачок между -180° и +180°.
    const deltaDegrees = normalizeRadians(angle - lastAngle) * 180 / Math.PI;
    const now = performance.now();
    const elapsed = Math.max((now - lastMoveTime) / 1000, 1 / 240);

    lastAngle = angle;
    lastMoveTime = now;
    wheelRotation += deltaDegrees;

    // Скорость = пройденный угол / время. Смешивание старой и новой скорости
    // сглаживает шум событий указателя и делает инерцию стабильнее.
    const measuredVelocity = deltaDegrees / elapsed;
    wheelVelocity = wheelVelocity * 0.65 + measuredVelocity * 0.35;

    scheduleWheelTransform();
    addSoundMovement(deltaDegrees);
    // Пробег считаем всегда — даже без выделенного токена важно само вращение.
    addOdometerMovement(deltaDegrees);

    if (activeToken && activeTokenRotation !== null) {
        // Локально меняем mesh каждый кадр — это даёт мгновенную плавную реакцию.
        // В сеть угол отправляется реже функцией broadcastRotation.
        activeTokenRotation += deltaDegrees;
        setTokenVisualRotation(activeToken, activeTokenRotation);
        // Пока сервер не подтвердил блокировку, меняем только локальную картинку.
        // После подтверждения acquirePilotLockForRotation отправит свежий угол.
        if (pilotLockConfirmed) {
            broadcastRotation(activeToken, activeTokenRotation, false, rotationSessionId);
        }
    }
}

function scheduleWheelTransform() {
    // Сколько бы событий мыши ни пришло за кадр, картинка повернётся один раз —
    // на последний угол.
    if (wheelTransformFrame !== null) return;
    wheelTransformFrame = requestAnimationFrame(() => {
        wheelTransformFrame = null;
        if (wheelBodyElement) wheelBodyElement.style.transform = `rotate(${wheelRotation}deg)`;
    });
}

function dragWheel(event) {
    // clamp не даёт контейнеру выйти за видимые границы окна.
    wheelX = clamp(
        event.clientX - offsetX,
        0,
        Math.max(0, window.innerWidth - wheelElement.offsetWidth)
    );
    wheelY = clamp(
        event.clientY - offsetY,
        0,
        Math.max(0, window.innerHeight - wheelElement.offsetHeight)
    );

    wheelElement.style.left = `${wheelX}px`;
    wheelElement.style.top = `${wheelY}px`;

    // Штурвал могли подтащить к нижнему краю — таблица перевернётся вверх.
    positionLeaderboard();
}

function finishInteraction(allowInertia) {
    if (!interactionMode) return;

    // Сохраняем нужные значения в локальные переменные до очистки состояния.
    const completedMode = interactionMode;
    const token = activeToken;
    const rotation = activeTokenRotation;

    interactionMode = null;
    activePointerId = null;
    rotationCenter = null;
    activeToken = null;
    activeTokenRotation = null;
    lastAngle = null;
    lastMoveTime = null;
    soundAccumulator = 0;

    if (wheelBodyElement) wheelBodyElement.style.cursor = "grab";

    // Перемещение и изменение размера не должны запускать старую инерцию.
    if (completedMode !== "rotate") {
        wheelVelocity = 0;
        return;
    }

    // Отпускание штурвала — естественный момент записать накрученный путь.
    // Если дальше запустится инерция, её путь сохранится отдельно.
    saveOdometer();
    // Штурвал отпущен — журнал можно обновить (если не началась инерция).
    renderOdometer();

    // На внешнем хостинге короткий жест может закончиться раньше ответа о
    // блокировке. Запоминаем результат и завершим его сразу после подтверждения.
    if (token && !pilotLockConfirmed) {
        pendingLockCompletion = {
            token,
            rotation,
            velocity: wheelVelocity,
            allowInertia,
            sessionId: rotationSessionId
        };
        wheelVelocity = 0;
        return;
    }

    inertiaToken = token;
    inertiaTokenRotation = rotation;

    // Инерция запускается только после вращения и при достаточной скорости.
    if (allowInertia && Math.abs(wheelVelocity) >= INERTIA_START_SPEED) {
        startInertia();
        return;
    }

    wheelVelocity = 0;
    persistFinalRotation(token, rotation);
    rotationSessionId = null;
}

function startInertia() {
    // На всякий случай отменяем предыдущий кадр, чтобы не существовало двух
    // параллельных циклов инерции.
    if (inertiaFrame !== null) cancelAnimationFrame(inertiaFrame);
    inertiaLastTime = performance.now();

    const animate = (now) => {
        if (!wheelElement) {
            cancelInertia(false);
            return;
        }

        // requestAnimationFrame передаёт текущее время. Разница времён делает
        // физику одинаковой на мониторах 60, 120 и 144 Гц. Ограничение 0.05
        // защищает от огромного скачка после зависания или смены вкладки.
        const elapsed = Math.min((now - inertiaLastTime) / 1000, 0.05);
        inertiaLastTime = now;

        // Экспоненциальное торможение плавно уменьшает скорость независимо
        // от количества кадров в секунду.
        wheelVelocity *= Math.exp(-INERTIA_FRICTION * elapsed);

        if (Math.abs(wheelVelocity) < INERTIA_STOP_SPEED) {
            const token = inertiaToken;
            const rotation = inertiaTokenRotation;
            const sessionId = rotationSessionId;
            cancelInertia(false);
            persistFinalRotation(token, rotation, sessionId);
            rotationSessionId = null;
            saveOdometer();
            // Инерция закончилась — обновляем журнал.
            renderOdometer();
            return;
        }

        // Пройденный за кадр угол = скорость в градусах/сек × время кадра.
        const deltaDegrees = wheelVelocity * elapsed;
        wheelRotation += deltaDegrees;
        wheelBodyElement.style.transform = `rotate(${wheelRotation}deg)`;
        addSoundMovement(deltaDegrees);
        // Инерция — тоже честно накрученный путь.
        addOdometerMovement(deltaDegrees);

        if (inertiaToken && inertiaTokenRotation !== null) {
            inertiaTokenRotation += deltaDegrees;
            setTokenVisualRotation(inertiaToken, inertiaTokenRotation);
            broadcastRotation(inertiaToken, inertiaTokenRotation, false, rotationSessionId);
        }

        inertiaFrame = requestAnimationFrame(animate);
    };

    inertiaFrame = requestAnimationFrame(animate);
}

function cancelInertia(persist) {
    // persist=true означает: перед остановкой нужно отправить итоговый угол.
    if (inertiaFrame !== null) cancelAnimationFrame(inertiaFrame);

    const token = inertiaToken;
    const rotation = inertiaTokenRotation;
    inertiaFrame = null;
    inertiaToken = null;
    inertiaTokenRotation = null;
    inertiaLastTime = null;
    wheelVelocity = 0;

    if (persist) {
        persistFinalRotation(token, rotation, rotationSessionId);
        rotationSessionId = null;
    }

    // Инерцию прервали новым захватом или закрытием — путь сохраняем в любом случае.
    saveOdometer();
}

function persistFinalRotation(token, rotation, sessionId = rotationSessionId) {
    if (!token || rotation === null) return;

    // Финальное обновление отличается от промежуточного: оно записывает
    // настоящий rotation в документ Foundry, чтобы угол сохранился в мире.
    broadcastRotation(token, rotation, true, sessionId);
}

function broadcastRotation(token, rotation, final, sessionId) {
    // Итоговый угол сохраняется в документ токена всегда и сразу.
    if (final) {
        queueTokenDocumentUpdate(token, rotation, true, sessionId);
        return;
    }

    // Промежуточные углы ограничиваем по времени: чаще не нужно, остальные
    // клиенты всё равно плавно доводят картинку между сообщениями.
    const now = performance.now();
    if (now - lastNetworkUpdate < NETWORK_UPDATE_DELAY) return;
    lastNetworkUpdate = now;

    // Сообщение через сокет: другие игроки видят поворот вживую, а документ
    // токена не меняется. Себе сокет сообщение не присылает.
    game.socket.emit(SOCKET_NAME, {
        type: "rotation",
        sceneId: token.document.parent?.id,
        tokenId: token.id,
        rotation,
        sessionId,
        userId: game.user.id
    });

    // Раз в несколько секунд продлеваем блокировку пилота — это единственное
    // изменение документа за время вращения.
    if (now - lastPilotLockRefresh >= PILOT_LOCK_REFRESH_INTERVAL) {
        lastPilotLockRefresh = now;
        queueTokenDocumentUpdate(token, rotation, false, sessionId);
    }
}

function queueTokenDocumentUpdate(token, rotation, final, sessionId) {
    const update = { token, rotation, final, sessionId };

    if (final) {
        // Финал заменяет ещё не отправленные промежуточные значения своей
        // сессии, но никогда не вытесняется обновлениями следующей сессии.
        for (let index = pendingTokenUpdates.length - 1; index >= 0; index--) {
            const pending = pendingTokenUpdates[index];
            if (pending.token === token && pending.sessionId === sessionId && !pending.final) {
                pendingTokenUpdates.splice(index, 1);
            }
        }
        pendingTokenUpdates.push(update);
    } else {
        // Объединяем только промежуточные углы того же токена и той же сессии.
        // Финалы и обновления других сессий сохраняют строгий порядок.
        const existingIndex = pendingTokenUpdates.findIndex((pending) => (
            pending.token === token &&
            pending.sessionId === sessionId &&
            !pending.final
        ));

        if (existingIndex >= 0) {
            pendingTokenUpdates[existingIndex] = update;
        } else {
            pendingTokenUpdates.push(update);
        }
    }

    flushTokenDocumentUpdate();
}

async function flushTokenDocumentUpdate() {
    // Пока предыдущий запрос не завершён, новый не запускаем. Это сохраняет
    // порядок пакетов и не позволяет старому ответу прийти после нового.
    if (networkUpdateInFlight || pendingTokenUpdates.length === 0) return;

    // shift забирает первый элемент очереди по принципу FIFO.
    const update = pendingTokenUpdates.shift();
    networkUpdateInFlight = true;

    try {
        // Перед каждой отправкой убеждаемся, что сессия всё ещё владеет токеном.
        // Это не позволяет запоздавшей очереди проигравшего игрока перехватить
        // управление обратно.
        const currentLock = update.token.document.getFlag(MODULE_ID, "pilotLock");
        if (
            currentLock?.userId !== game.user.id ||
            currentLock?.sessionId !== update.sessionId
        ) return;

        // В финале сохраняем настоящий rotation. Промежуточное обновление
        // теперь нужно только для продления блокировки (сам угол идёт через
        // сокет), поэтому в нём, кроме срока блокировки, ничего не меняется.
        // liveRotation очищаем на случай, если его оставила старая версия модуля.
        const changes = update.final
            ? {
                rotation: normalizeDegrees(update.rotation),
                [`flags.${MODULE_ID}.liveRotation`]: null,
                [`flags.${MODULE_ID}.sessionId`]: update.sessionId
            }
            : {};

        // Продлеваем только срок уже существующей блокировки, не перезаписывая
        // userId и sessionId. Поэтому долгое вращение не потеряет владельца.
        changes[`flags.${MODULE_ID}.pilotLock.expiresAt`] = Date.now() + PILOT_LOCK_TIMEOUT;

        // await ждёт подтверждения Foundry. Блок finally выполнится и при успехе,
        // и при ошибке, поэтому очередь не останется навсегда заблокированной.
        await update.token.document.update(
            changes,
            {
                animate: false,
                [MODULE_ID]: {
                    rotation: update.rotation,
                    final: update.final,
                    sessionId: update.sessionId
                }
            }
        );

        // Блокировка снимается только после подтверждённого сохранения финала.
        // Поэтому следующий пилот начнёт уже от актуального rotation.
        if (update.final) await releasePilotLock(update.token, update.sessionId);
    } catch (error) {
        console.error(`${MODULE_ID} | Не удалось передать поворот токена`, error);
    } finally {
        networkUpdateInFlight = false;

        // Локальная картинка управляется указателем каждый кадр. Возвращаем ей
        // наиболее свежий угол после ответа Foundry, который мог применить
        // более старое промежуточное значение документа.
        const liveRotation = getLiveTokenRotation(update.token);
        if (liveRotation !== null) setTokenVisualRotation(update.token, liveRotation);

        if (pendingTokenUpdates.length) flushTokenDocumentUpdate();
    }
}

function getLiveTokenRotation(token) {
    // Пока пользователь или инерция продолжают движение, документ может хранить
    // более старое значение. Эта функция возвращает самый свежий локальный угол.
    if (activeToken === token && activeTokenRotation !== null) return activeTokenRotation;
    if (inertiaToken === token && inertiaTokenRotation !== null) return inertiaTokenRotation;
    return null;
}

// Создаёт данные временного владельца штурвала. sessionId отличает два
// последовательных захвата одного и того же пользователя.
function createPilotLock(sessionId) {
    return {
        userId: game.user.id,
        sessionId,
        expiresAt: Date.now() + PILOT_LOCK_TIMEOUT
    };
}

// Просроченный флаг не мешает новому игроку забрать управление.
function isPilotLockActive(lock) {
    return Boolean(
        lock?.userId &&
        lock?.sessionId &&
        Number.isFinite(lock.expiresAt) &&
        lock.expiresAt > Date.now()
    );
}

async function releasePilotLock(token, sessionId) {
    if (!token || !sessionId) return;

    // Не удаляем чужую или уже заменённую блокировку.
    const lock = token.document.getFlag(MODULE_ID, "pilotLock");
    if (lock?.userId !== game.user.id || lock?.sessionId !== sessionId) return;

    try {
        await token.document.update({
            [`flags.${MODULE_ID}.pilotLock`]: null
        });
    } catch (error) {
        // Даже при сетевой ошибке флаг освободится по expiresAt.
        console.error(`${MODULE_ID} | Не удалось снять блокировку токена`, error);
    }
}

function abortLocalRotationForPilotLock() {
    const lostToken = activeToken ?? inertiaToken ?? pendingLockCompletion?.token;
    const lostSessionId = rotationSessionId ?? pendingLockCompletion?.sessionId;

    if (inertiaFrame !== null) cancelAnimationFrame(inertiaFrame);

    inertiaFrame = null;
    inertiaToken = null;
    inertiaTokenRotation = null;
    inertiaLastTime = null;
    wheelVelocity = 0;

    interactionMode = null;
    activePointerId = null;
    rotationCenter = null;
    activeToken = null;
    activeTokenRotation = null;
    lastAngle = null;
    lastMoveTime = null;
    rotationSessionId = null;
    pilotLockConfirmed = false;
    pilotLockRequestSessionId = null;
    pendingLockCompletion = null;

    // Не отправляем оставшиеся в очереди углы сессии, которая потеряла право
    // управления. Уже выполняющийся запрос отменить нельзя, но очередь очищается.
    for (let index = pendingTokenUpdates.length - 1; index >= 0; index--) {
        const pending = pendingTokenUpdates[index];
        if (pending.token === lostToken && pending.sessionId === lostSessionId) {
            pendingTokenUpdates.splice(index, 1);
        }
    }

    if (wheelBodyElement) wheelBodyElement.style.cursor = "grab";

    // Управление токеном потеряно, но штурвал-то крутили — путь засчитываем.
    saveOdometer();
}

function applyRemoteRotation(token, rotation, final, continuous, sessionId) {
    if (!Number.isFinite(rotation)) return;

    // mesh хранит угол в радианах, остальная логика модуля — в градусах.
    const now = performance.now();
    const visualRotation = token.mesh.rotation * 180 / Math.PI;
    const existing = remoteRotations.get(token.id);
    const current = existing?.current ?? visualRotation;
    // Углы одной сессии можно складывать непрерывно: 350°, 370°, 390°.
    // Для новой сессии выбираем кратчайший переход от текущего изображения,
    // чтобы новый захват не вызывал случайный полный оборот.
    const sameSession = existing && (!sessionId || existing.sessionId === sessionId);
    const target = sameSession
        ? existing.target + (
            continuous && existing.continuous
                ? rotation - existing.sourceRotation
                : normalizeDegreesDelta(rotation - existing.sourceRotation)
        )
        : current + normalizeDegreesDelta(rotation - current);

    // Финальное обновление rotation уже могло изменить mesh. Возвращаем
    // текущую интерполированную позицию до следующей отрисовки браузера.
    if (existing) setTokenVisualRotation(token, current);

    remoteRotations.set(token.id, {
        token,
        current,
        target,
        sourceRotation: rotation,
        continuous,
        sessionId,
        final,
        lastTime: now,
        receivedAt: now
    });

    // Некоторые обновления Placeable Foundry применяются после updateToken.
    // Повторяем восстановление в микрозадаче, всё ещё до показа кадра.
    queueMicrotask(() => {
        const state = remoteRotations.get(token.id);
        if (state) setTokenVisualRotation(state.token, state.current);
    });

    startRemoteAnimation();
}

function startRemoteAnimation() {
    // Для всех удалённых токенов достаточно одного общего цикла кадров.
    if (remoteAnimationFrame !== null) return;

    const animate = (now) => {
        for (const [tokenId, state] of remoteRotations) {
            if (!state.token?.mesh) {
                remoteRotations.delete(tokenId);
                continue;
            }

            const elapsed = Math.min(now - state.lastTime, 100);
            state.lastTime = now;
            // Экспоненциальная интерполяция каждый кадр приближает current к target.
            // Формула учитывает elapsed, поэтому плавность не зависит от FPS.
            const blend = 1 - Math.exp(-elapsed / REMOTE_SMOOTHING_TIME);
            state.current += (state.target - state.current) * blend;
            setTokenVisualRotation(state.token, state.current);

            // После достижения финального угла удаляем состояние из Map.
            // Для незавершённого движения есть запасной таймаут: он не позволяет
            // бесконечно держать анимацию, если финальный пакет потерялся.
            if (state.final && Math.abs(state.target - state.current) < 0.05) {
                setTokenVisualRotation(state.token, state.target);
                remoteRotations.delete(tokenId);
            } else if (!state.final && now - state.receivedAt > 500 && Math.abs(state.target - state.current) < 0.05) {
                remoteRotations.delete(tokenId);
            }
        }

        if (remoteRotations.size) {
            remoteAnimationFrame = requestAnimationFrame(animate);
        } else {
            remoteAnimationFrame = null;
        }
    };

    remoteAnimationFrame = requestAnimationFrame(animate);
}

function setTokenVisualRotation(token, rotation) {
    // PIXI/Foundry использует радианы: градусы × π / 180.
    if (token?.mesh) token.mesh.rotation = rotation * Math.PI / 180;
}

function addSoundMovement(deltaDegrees) {
    // Накапливаем абсолютный путь, поэтому звук одинаково работает при
    // вращении по и против часовой стрелки.
    soundAccumulator += Math.abs(deltaDegrees);
    const now = performance.now();

    if (
        !soundTemplate ||
        soundAccumulator < SOUND_STEP ||
        now - lastSoundTime < MIN_SOUND_INTERVAL
    ) return;

    lastSoundTime = now;
    soundAccumulator %= SOUND_STEP;

    // Свободный элемент позволяет следующему щелчку начаться до конца предыдущего.
    const clickSound = getFreeSound();
    clickSound.currentTime = 0;
    clickSound.volume = SOUND_VOLUME_MIN + Math.random() * SOUND_VOLUME_RANGE;
    clickSound.play().catch(() => {});
}

// --------------------------------------------------
// Одометр
// --------------------------------------------------

function addOdometerMovement(deltaDegrees) {
    // Как и звук, считаем абсолютный путь: вращение в обе стороны наматывает
    // километры одинаково.
    unsavedOdometerDegrees += Math.abs(deltaDegrees);
    renderOdometer();

    // Во время долгого вращения периодически сохраняем результат, чтобы при
    // закрытии вкладки потерялись максимум последние несколько секунд.
    if (performance.now() - lastOdometerSave >= ODOMETER_SAVE_DELAY) saveOdometer();
}

async function saveOdometer() {
    // Одновременно идёт только одна запись: иначе два запроса могли бы прочитать
    // одно и то же старое значение и одна прибавка потерялась бы.
    if (odometerSaveInFlight || unsavedOdometerDegrees <= 0) return;

    const amount = unsavedOdometerDegrees;
    unsavedOdometerDegrees = 0;
    savingOdometerDegrees = amount;
    odometerSaveInFlight = true;
    lastOdometerSave = performance.now();

    try {
        // Каждый игрок пишет только во флаг своего пользователя. Права ГМа для
        // этого не нужны, а гонок между игроками не бывает.
        const saved = getSavedOdometer(game.user);
        await game.user.setFlag(MODULE_ID, ODOMETER_FLAG, saved + amount);
    } catch (error) {
        // При ошибке возвращаем путь в несохранённый — попробуем в следующий раз.
        unsavedOdometerDegrees += amount;
        console.error(`${MODULE_ID} | Не удалось сохранить пробег штурвала`, error);
    } finally {
        savingOdometerDegrees = 0;
        odometerSaveInFlight = false;
        renderOdometer();

        // Пока шла запись, штурвал мог успеть остановиться. Тогда остаток
        // сохраняем сразу, а не ждём следующего вращения.
        const wheelMoving = interactionMode === "rotate" || inertiaFrame !== null;
        if (unsavedOdometerDegrees > 0 && !wheelMoving) saveOdometer();
    }
}

function getSavedOdometer(user) {
    const value = user.getFlag(MODULE_ID, ODOMETER_FLAG);
    return Number.isFinite(value) ? value : 0;
}

function getOdometerDegrees(user) {
    // Для себя показываем ещё и не сохранённый путь — цифры крутятся вживую.
    // Чужой пробег видим только сохранённым.
    const saved = getSavedOdometer(user);
    if (user.id !== game.user.id) return saved;
    return saved + savingOdometerDegrees + unsavedOdometerDegrees;
}

function degreesToMeters(degrees) {
    // Путь точки на ободе = число оборотов × длина окружности (π × диаметр).
    const diameter = game.settings.get(MODULE_ID, "wheelDiameter") ?? DEFAULT_WHEEL_DIAMETER;
    return (degrees / 360) * Math.PI * diameter;
}

function isImperialWorld() {
    // 1. Ручной выбор в настройках модуля важнее любой автоматики.
    const choice = game.settings.get(MODULE_ID, "unitSystem");
    if (choice === "metric") return false;
    if (choice === "imperial") return true;

    // 2. В D&D 5e есть отдельная настройка «метрические единицы длины».
    //    Проверяем, что она зарегистрирована: в других системах её нет.
    if (game.settings.settings.has("dnd5e.metricLengthUnits")) {
        return !game.settings.get("dnd5e", "metricLengthUnits");
    }

    // 3. Иначе смотрим, в чём игровая система по умолчанию меряет сетку.
    //    Сцену не берём: у разных сцен единицы бывают разными, и счётчик
    //    «прыгал» бы между футами и метрами при переходе со сцены на сцену.
    const gridUnits = String(game.system.grid?.units ?? "").trim().toLowerCase();
    return /^(ft|feet|foot|mi|mile|miles|yd|yards?|фт|фут|миль)/.test(gridUnits);
}

// Ступени показа: для каждой единицы — до какого значения ею пользоваться
// и сколько знаков после запятой показывать. Знаков меньше, чем больше число,
// поэтому длина надписи остаётся примерно одинаковой: 3,1 м → 250 м → 1,25 км.
const METRIC_STEPS = [
    { unit: "m", factor: 1, below: 10, digits: 1 },
    { unit: "m", factor: 1, below: 1000, digits: 0 },
    { unit: "km", factor: 1000, below: 10, digits: 2 },
    { unit: "km", factor: 1000, below: 100, digits: 1 },
    { unit: "km", factor: 1000, below: Infinity, digits: 0 }
];

const IMPERIAL_STEPS = [
    { unit: "ft", factor: 0.3048, below: 10, digits: 1 },
    { unit: "ft", factor: 0.3048, below: 5280, digits: 0 },
    { unit: "mi", factor: 1609.344, below: 10, digits: 2 },
    { unit: "mi", factor: 1609.344, below: 100, digits: 1 },
    { unit: "mi", factor: 1609.344, below: Infinity, digits: 0 }
];

function formatDistance(degrees) {
    const meters = degreesToMeters(degrees);
    const steps = isImperialWorld() ? IMPERIAL_STEPS : METRIC_STEPS;

    // Пустой пробег показываем просто «0 м», без «0,0».
    if (meters <= 0) return formatWithUnit("0", steps[0].unit);

    // Берём первую ступень, в которую значение помещается ПОСЛЕ округления.
    // Иначе 999,7 м превратилось бы в «1000 м» вместо «1,00 км».
    const step = steps.find(({ factor, below, digits }) => {
        const rounded = Number((meters / factor).toFixed(digits));
        return rounded < below;
    });

    // Intl.NumberFormat ставит разделители по языку Foundry: «1 234,5» для
    // русского, «1,234.5» для английского. Одинаковое число знаков после
    // запятой не даёт цифрам дёргаться во время вращения.
    return formatWithUnit(getNumberFormatter(step.digits).format(meters / step.factor), step.unit);
}

function getNumberFormatter(digits) {
    const key = `${game.i18n.lang}|${digits}`;
    let formatter = numberFormatters.get(key);
    if (!formatter) {
        formatter = new Intl.NumberFormat(game.i18n.lang, {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        });
        numberFormatters.set(key, formatter);
    }
    return formatter;
}

function formatWithUnit(value, unit) {
    // В ступенях хранится не текст, а код единицы (m, km, ft, mi). Подпись
    // берётся из файла перевода. Шаблон «{value} {unit}» тоже переводится:
    // если в каком-то языке единица пишется перед числом или без пробела,
    // переводчик поменяет порядок, не трогая код.
    return game.i18n.format("SHIP_WHEEL.Odometer.Distance", {
        value,
        unit: t(`Units.${unit}`)
    });
}

function renderOdometer() {
    // Планируем перерисовку на ближайший кадр. Сколько бы раз за кадр её ни
    // попросили, выполнится она один раз.
    if (odometerRenderFrame !== null) return;
    odometerRenderFrame = requestAnimationFrame(() => {
        odometerRenderFrame = null;
        renderOdometerNow();
    });
}

function renderOdometerNow() {
    if (!odometerElement) return;

    const text = formatDistance(getOdometerDegrees(game.user));
    drawOdometer(text);

    // Всё, что меняет текст на странице, — только когда штурвал стоит:
    // подпись для экранных читалок и журнал. Во время вращения это снова
    // заставляло бы браузер пересчитывать стили всей страницы. Когда штурвал
    // остановится, журнал и подпись обновятся.
    if (isWheelMoving()) return;
    odometerElement.setAttribute("aria-label", text);
    if (leaderboardElement.style.display !== "none") renderLeaderboard();
}

function isWheelMoving() {
    return interactionMode === "rotate" || inertiaFrame !== null;
}

function drawOdometer(text) {
    if (!odometerCanvas || text === odometerCanvasText) return;
    odometerCanvasText = text;

    const fontSize = getOdometerFontSize();
    const font = `${fontSize}px monospace`;
    // На экранах с высокой плотностью пикселей рисуем в увеличенном масштабе,
    // иначе цифры будут размытыми.
    const ratio = window.devicePixelRatio || 1;
    const context = odometerCanvas.getContext("2d");

    context.font = font;
    const width = Math.ceil(context.measureText(text).width);
    const height = Math.ceil(fontSize * 1.3);

    // Размер холста меняем, только когда он действительно изменился. Шрифт
    // моноширинный, поэтому ширина зависит лишь от числа символов: это
    // бывает редко (например, 9,9 м → 10 м), а не каждый кадр.
    if (odometerCanvas.width !== width * ratio || odometerCanvas.height !== height * ratio) {
        odometerCanvas.width = width * ratio;
        odometerCanvas.height = height * ratio;
        odometerCanvas.style.width = `${width}px`;
        odometerCanvas.style.height = `${height}px`;
    }

    // Смена размера холста сбрасывает его настройки, поэтому задаём их каждый раз.
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = font;
    context.fillStyle = "#f3dca2";
    context.textBaseline = "middle";
    context.fillText(text, 0, height / 2);
}

function renderLeaderboard() {
    // Показываем всех, кто хоть раз крутил штурвал, от лучшего к худшему.
    const sailors = game.users
        .map((user) => ({ user, degrees: getOdometerDegrees(user) }))
        .filter(({ degrees }) => degrees > 0)
        .sort((a, b) => b.degrees - a.degrees);

    // Быстрый путь — во время вращения он срабатывает почти всегда: те же игроки
    // в том же порядке. Меняем только текст пробега. Высота журнала при этом
    // не меняется, поэтому и сторону раскрытия пересчитывать не нужно.
    // Имя тоже входит в ключ: если игрок переименовался, журнал пересоберётся.
    const order = sailors.map(({ user }) => `${user.id}:${user.name}`).join("|");
    if (order === leaderboardOrder && leaderboardElement.isConnected) {
        sailors.forEach(({ degrees }, index) => {
            const text = formatDistance(degrees);
            const cell = leaderboardDistanceCells[index];
            // Не трогаем DOM, если текст не изменился.
            if (cell.textContent !== text) cell.textContent = text;
        });
        return;
    }
    leaderboardOrder = order;
    leaderboardDistanceCells = [];

    // Имена вставляем через textContent, а не innerHTML: имя пользователя —
    // произвольный текст, и в нём не должна выполняться разметка.
    leaderboardElement.replaceChildren();

    const title = document.createElement("div");
    title.textContent = t("Leaderboard.Title");
    Object.assign(title.style, { fontWeight: "bold", marginBottom: "2px" });
    leaderboardElement.appendChild(title);

    if (!sailors.length) {
        const empty = document.createElement("div");
        empty.textContent = t("Leaderboard.Empty");
        leaderboardElement.appendChild(empty);
    }

    sailors.forEach(({ user, degrees }, index) => {
        const isMe = user.id === game.user.id;
        const row = document.createElement("div");
        Object.assign(row.style, {
            display: "flex",
            alignItems: "center",
            gap: "6px",
            fontWeight: isMe ? "bold" : "normal"
        });

        // Место в рейтинге — приглушённым цветом, чтобы не спорить с именем.
        const place = document.createElement("span");
        place.textContent = `${index + 1}.`;
        Object.assign(place.style, { opacity: "0.6", minWidth: "1.5em", textAlign: "right" });

        const name = document.createElement("span");
        name.textContent = user.name;
        Object.assign(name.style, {
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
        });

        const distance = document.createElement("span");
        distance.textContent = formatDistance(degrees);
        // marginLeft: auto прижимает пробег к правому краю строки.
        Object.assign(distance.style, { marginLeft: "auto", paddingLeft: "12px", whiteSpace: "nowrap" });
        leaderboardDistanceCells.push(distance);

        row.append(place, name, distance);
        leaderboardElement.appendChild(row);
    });

    // Кнопка выбора штурвала — внизу журнала, под списком рулевых.
    leaderboardElement.appendChild(createSkinsButton());

    // Высота таблицы известна только после заполнения, поэтому сторону
    // раскрытия выбираем в самом конце.
    positionLeaderboard();
}

function positionLeaderboard() {
    // Таблица открывается вниз, но если снизу ей не хватает места, а сверху
    // свободнее — переворачивается вверх и закрывает собой штурвал.
    if (!leaderboardElement || leaderboardElement.style.display === "none") return;

    const plate = odometerElement.getBoundingClientRect();
    const boardHeight = leaderboardElement.offsetHeight;
    const spaceBelow = window.innerHeight - plate.bottom;
    const spaceAbove = plate.top;
    const openUp = spaceBelow < boardHeight + 4 && spaceAbove > spaceBelow;

    leaderboardElement.style.top = openUp ? "auto" : "calc(100% + 4px)";
    leaderboardElement.style.bottom = openUp ? "calc(100% + 4px)" : "auto";
}

function getOdometerFontSize() {
    // Табличка масштабируется вместе со штурвалом, но не становится нечитаемой.
    return Math.max(11, Math.round(wheelSize * 0.075));
}

function getWheelCenter() {
    // getBoundingClientRect возвращает положение элемента относительно окна.
    const rect = wheelElement.getBoundingClientRect();
    return {
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2
    };
}

function normalizeRadians(value) {
    // atan2 работает в диапазоне -π…+π. При пересечении границы обычная разница
    // почти равна полному обороту; здесь превращаем её в маленький реальный шаг.
    if (value > Math.PI) return value - Math.PI * 2;
    if (value < -Math.PI) return value + Math.PI * 2;
    return value;
}

function normalizeDegrees(value) {
    // Приводим любой угол (например 725° или -10°) к диапазону 0…360°,
    // который ожидает поле rotation документа Foundry.
    return ((value % 360) + 360) % 360;
}

function normalizeDegreesDelta(value) {
    // Приводим разницу углов к диапазону -180…+180°, то есть выбираем
    // кратчайшее направление поворота.
    return ((value + 180) % 360 + 360) % 360 - 180;
}

function t(key) {
    // Короткая обёртка над переводами: все ключи модуля лежат в разделе
    // SHIP_WHEEL файлов lang/*.json, поэтому в коде пишем только хвост —
    // t("Leaderboard.Title") вместо game.i18n.localize("SHIP_WHEEL.Leaderboard.Title").
    return game.i18n.localize(`SHIP_WHEEL.${key}`);
}

function clamp(value, minimum, maximum) {
    // Универсальное ограничение числа заданным диапазоном.
    return Math.min(maximum, Math.max(minimum, value));
}
// --------------------------------------------------
// Скины штурвала
// --------------------------------------------------

// Загруженный список скинов: [{ id, image, sound?, name }]. Пока файл не прочитан,
// здесь пусто, и штурвал показывает классическую картинку.
let skins = [];

async function loadSkins() {
    try {
        const response = await fetch(SKINS_FILE);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();

        // Берём только записи, у которых есть id и картинка: опечатка в одной
        // строке файла не должна ломать весь список.
        skins = Array.isArray(data)
            ? data.filter((skin) => typeof skin?.id === "string" && typeof skin?.image === "string")
            : [];
    } catch (error) {
        console.error(`${MODULE_ID} | Не удалось загрузить список скинов`, error);
        ui.notifications.warn(t("Skins.LoadFailed"));
        skins = [];
    }

    // Список мог загрузиться уже после того, как штурвал открыли.
    applySkin();
}

function getActiveSkin() {
    // Если выбранный скин удалили из файла, откатываемся к классическому.
    const selectedId = game.settings.get(MODULE_ID, "wheelSkin");
    return skins.find((skin) => skin.id === selectedId)
        ?? skins.find((skin) => skin.id === DEFAULT_SKIN_ID)
        ?? null;
}

function getSkinImagePath(skin = getActiveSkin()) {
    return `modules/${MODULE_ID}/${skin?.image ?? DEFAULT_SKIN_IMAGE}`;
}

function getSkinSoundPath(skin = getActiveSkin()) {
    // У скина может не быть своего звука — тогда стандартный щелчок штурвала.
    const sound = typeof skin?.sound === "string" && skin.sound ? skin.sound : DEFAULT_SKIN_SOUND;
    return `modules/${MODULE_ID}/${sound}`;
}

function loadSkinSound() {
    // Готовим «образец» звука: при каждом щелчке он копируется через
    // cloneNode, чтобы быстрые щелчки могли звучать одновременно.
    soundTemplate = new Audio(getSkinSoundPath());
    soundTemplate.preload = "auto";
    soundPool = [];
}

function getFreeSound() {
    // Свободен элемент, который не играет: ещё не запускался или уже доиграл.
    let sound = soundPool.find((entry) => entry.paused || entry.ended);
    if (!sound) {
        // Все заняты — щелчки идут чаще, чем длится звук. Добавляем ещё один.
        // Пул растёт только до нужного размера: обычно хватает 5–6 элементов.
        sound = soundTemplate.cloneNode();
        soundPool.push(sound);
    }
    return sound;
}

function getSkinLabel(skin) {
    // Название может быть строкой или объектом с переводами: { "en": ..., "ru": ... }.
    // Ищем язык Foundry, затем английский, затем показываем id.
    if (typeof skin.name === "string") return skin.name;
    return skin.name?.[game.i18n.lang] ?? skin.name?.en ?? skin.id;
}

function applySkin() {
    // Скин меняют, пока штурвал открыт: сразу обновляем и картинку, и звук.
    // Если штурвал закрыт, всё подхватится при следующем открытии.
    if (!wheelBodyElement) return;
    wheelBodyElement.style.backgroundImage = `url('${getSkinImagePath()}')`;
    loadSkinSound();
}

function createSkinsButton() {
    // Обычная кнопка Foundry выбилась бы из стиля журнала, поэтому это div,
    // оформленный под его текст.
    const button = document.createElement("div");
    button.setAttribute("role", "button");
    button.textContent = t("Skins.Button");
    Object.assign(button.style, {
        marginTop: "4px",
        paddingTop: "4px",
        borderTop: "1px solid rgba(210, 170, 90, 0.4)",
        textAlign: "center",
        cursor: "pointer",
        opacity: "0.8"
    });

    button.addEventListener("mouseenter", () => { button.style.opacity = "1"; });
    button.addEventListener("mouseleave", () => { button.style.opacity = "0.8"; });
    button.addEventListener("click", (event) => {
        // Иначе клик дойдёт до таблички и свернёт журнал.
        event.stopPropagation();
        SkinPicker.open();
    });
    return button;
}

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

// Окно выбора штурвала. Сетка карточек с превью; клик по карточке сразу
// применяет скин, а окно остаётся открытым, чтобы можно было сравнить.
class SkinPicker extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: `${MODULE_ID}-skin-picker`,
        classes: [MODULE_ID],
        position: { width: 420, height: "auto" },
        window: {
            title: "SHIP_WHEEL.Skins.WindowTitle",
            icon: "fas fa-dharmachakra"
        },
        actions: {
            selectSkin: SkinPicker.#onSelectSkin
        }
    };

    static PARTS = {
        main: { template: `modules/${MODULE_ID}/templates/skin-picker.hbs` }
    };

    // Окно одно на клиента: повторное нажатие кнопки поднимает уже открытое.
    static open() {
        const existing = foundry.applications.instances.get(`${MODULE_ID}-skin-picker`);
        if (existing) return existing.bringToFront();
        new SkinPicker().render(true);
    }

    async _prepareContext(options) {
        const active = getActiveSkin();
        return {
            skins: skins.map((skin) => ({
                id: skin.id,
                src: getSkinImagePath(skin),
                label: getSkinLabel(skin),
                active: skin.id === active?.id
            }))
        };
    }

    static async #onSelectSkin(event, target) {
        // Внутри действий this — это само окно.
        await game.settings.set(MODULE_ID, "wheelSkin", target.dataset.skinId);
        this.render();
    }
}

// --------------------------------------------------
// API для других модулей
// --------------------------------------------------
//
// game.modules.get("ship-wheel").api.createWheel(container, options) вставляет
// штурвал в любой элемент чужого окна. Встроенный штурвал независим от
// основного: у него своё состояние, нет таблички пробега и таблицы рулевых,
// и он сам не поворачивает токены — модуль получает значение и решает сам.
// Подробности и пример — в API.md.

class EmbeddedWheel {
    // Все обработчики событий вешаются с этим сигналом: destroy() снимает их разом.
    #abort = new AbortController();
    #options;
    #body;
    #value;
    #min;
    #max;
    #disabled;
    #readOnly;

    // Состояние перетаскивания. Скорость — в единицах значения в секунду.
    #dragging = false;
    #lastAngle = 0;
    #lastMoveTime = 0;
    #velocity = 0;
    #valueAtStart = 0;

    // true с момента, как игрок взялся за штурвал, и до полной остановки.
    // Нужно, чтобы перехват докручивающегося штурвала считался тем же
    // движением, и чтобы на каждый onStart пришёл ровно один onEnd.
    #pending = false;

    // Номер кадра анимации: инерция или плавный переход к значению.
    // Одновременно идёт только что-то одно.
    #frame = null;

    // Номер кадра для отрисовки после движения мыши. Как и у основного
    // штурвала, картинку поворачиваем не чаще раза за кадр.
    #renderFrame = null;

    // Звук щелчков — как у основного штурвала, но со своим счётчиком.
    #soundTemplate = null;
    #soundAccumulator = 0;
    #lastSoundTime = 0;

    constructor(container, options = {}) {
        if (!(container instanceof HTMLElement)) {
            throw new Error(`${MODULE_ID} | createWheel: container должен быть HTML-элементом`);
        }

        this.#options = {
            value: 0,
            min: null,
            max: null,
            wrap: false,
            snap: null,
            ratio: 1,
            step: null,
            largeStep: null,
            inertia: false,
            friction: INERTIA_FRICTION,
            size: 160,
            skin: null,
            image: null,
            sound: true,
            odometer: false,
            disabled: false,
            readOnly: false,
            onStart: null,
            onInput: null,
            onChange: null,
            onEnd: null,
            ...options
        };

        // Шаг клавиш по умолчанию: шаг фиксированных положений, если он задан, иначе 1.
        this.#options.step ??= this.#options.snap ?? 1;
        this.#options.largeStep ??= this.#options.step * 10;

        this.#min = Number.isFinite(this.#options.min) ? this.#options.min : -Infinity;
        this.#max = Number.isFinite(this.#options.max) ? this.#options.max : Infinity;
        this.#value = this.#normalize(Number(this.#options.value) || 0);
        this.#disabled = Boolean(this.#options.disabled);
        this.#readOnly = Boolean(this.#options.readOnly);

        // Картинка и звук: явно переданные пути, иначе из скина. Скин — указанный
        // в опциях, иначе тот, что игрок выбрал для основного штурвала.
        const skin = skins.find((entry) => entry.id === this.#options.skin) ?? getActiveSkin();
        const image = this.#options.image ?? getSkinImagePath(skin);

        this.element = this.#createElement(image);
        container.appendChild(this.element);

        const sound = this.#options.sound;
        if (sound) {
            this.#soundTemplate = new Audio(typeof sound === "string" ? sound : getSkinSoundPath(skin));
            this.#soundTemplate.preload = "auto";
        }

        this.#render();
    }

    // ---------- Публичные методы ----------

    getValue() {
        return this.#value;
    }

    // Программная установка значения не вызывает колбэки: модуль и так знает,
    // какое значение поставил. animate: true — плавный поворот, например чтобы
    // показать движение штурвала, пришедшее от другого игрока.
    setValue(value, { animate = false } = {}) {
        const target = this.#normalize(Number(value) || 0);
        this.#stopFrame();
        if (animate) {
            this.#animateTo(target, { silent: true });
            return;
        }
        this.#value = target;
        this.#render();
    }

    setLimits(min, max) {
        this.#min = Number.isFinite(min) ? min : -Infinity;
        this.#max = Number.isFinite(max) ? max : Infinity;
        this.#value = this.#normalize(this.#value);
        this.#render();
    }

    setDisabled(disabled) {
        this.#disabled = Boolean(disabled);
        if (this.#disabled) this.#cancelInteraction();
        this.#render();
    }

    setReadOnly(readOnly) {
        this.#readOnly = Boolean(readOnly);
        if (this.#readOnly) this.#cancelInteraction();
        this.#render();
    }

    destroy() {
        this.#stopFrame();
        if (this.#renderFrame !== null) cancelAnimationFrame(this.#renderFrame);
        this.#abort.abort();
        this.element.remove();
        if (this.#options.odometer) saveOdometer();
    }

    // ---------- Значение ----------

    get #wraps() {
        // Кольцевой режим работает только при заданных пределах: значение
        // проходит через край и появляется с другой стороны (359° → 0°).
        return this.#options.wrap && Number.isFinite(this.#min) && Number.isFinite(this.#max) && this.#max > this.#min;
    }

    #normalize(value) {
        if (!this.#wraps) return clamp(value, this.#min, this.#max);
        const range = this.#max - this.#min;
        return this.#min + ((((value - this.#min) % range) + range) % range);
    }

    #snapped(value) {
        // Ближайшее фиксированное положение. Сетка отсчитывается от min, если он
        // задан: при min = 5 и snap = 10 положения будут 5, 15, 25…
        const snap = this.#options.snap;
        if (!(snap > 0)) return this.#normalize(value);
        const base = Number.isFinite(this.#min) ? this.#min : 0;
        return this.#normalize(base + Math.round((value - base) / snap) * snap);
    }

    #distance(from, to) {
        // Насколько повернуть от from к to. В кольцевом режиме — по короткой
        // дуге: от 350° к 10° это +20°, а не −340°.
        let delta = to - from;
        if (this.#wraps) {
            const range = this.#max - this.#min;
            delta = ((((delta + range / 2) % range) + range) % range) - range / 2;
        }
        return delta;
    }

    // Единственное место, где значение меняется от действий игрока или анимации.
    // Возвращает true, если штурвал действительно повернулся (не упёрся в предел).
    #move(valueDelta, source, { silent = false } = {}) {
        const before = this.#value;
        this.#value = this.#normalize(before + valueDelta);

        // В кольцевом режиме штурвал никогда не упирается, поэтому реальный
        // поворот равен запрошенному. Иначе — сколько вышло до предела.
        const delta = this.#wraps ? valueDelta : this.#value - before;
        if (delta === 0) return false;

        // Звук и пробег — по повороту самого штурвала, с учётом ratio.
        const wheelDelta = delta * this.#options.ratio;
        this.#playSound(wheelDelta);
        if (this.#options.odometer) addOdometerMovement(wheelDelta);

        this.#scheduleRender();
        if (!silent) this.#options.onInput?.(this.#value, { delta, source });
        return true;
    }

    // ---------- Отрисовка ----------

    #createElement(image) {
        const { signal } = this.#abort;
        const autoSize = this.#options.size === "auto";
        const size = `${this.#options.size}px`;

        // Внешний элемент принимает фокус и клавиши. role="slider" и aria-атрибуты
        // нужны экранным читалкам: для них штурвал — обычный ползунок.
        const element = document.createElement("div");
        element.className = "ship-wheel-embedded";
        element.setAttribute("role", "slider");
        Object.assign(element.style, {
            position: "relative",
            // size: "auto" — штурвал занимает всю ширину контейнера и остаётся круглым.
            width: autoSize ? "100%" : size,
            height: autoSize ? "auto" : size,
            aspectRatio: "1",
            touchAction: "none",
            userSelect: "none",
            outline: "none"
        });

        // Внутренний элемент — сама картинка, она и вращается.
        this.#body = document.createElement("div");
        Object.assign(this.#body.style, {
            position: "absolute",
            inset: "0",
            backgroundImage: `url('${image}')`,
            backgroundSize: "contain",
            backgroundRepeat: "no-repeat",
            backgroundPosition: "center",
            // Отдельный слой на видеокарте: поворот без перерисовки картинки.
            willChange: "transform"
        });
        element.appendChild(this.#body);

        element.addEventListener("pointerdown", (event) => this.#onPointerDown(event), { signal });
        element.addEventListener("pointermove", (event) => this.#onPointerMove(event), { signal });
        element.addEventListener("pointerup", (event) => this.#onPointerUp(event), { signal });
        element.addEventListener("pointercancel", (event) => this.#onPointerUp(event), { signal });
        element.addEventListener("keydown", (event) => this.#onKeyDown(event), { signal });
        return element;
    }

    #scheduleRender() {
        // Сколько бы раз значение ни поменялось за кадр, рисуем один раз.
        if (this.#renderFrame !== null) return;
        this.#renderFrame = requestAnimationFrame(() => {
            this.#renderFrame = null;
            this.#render();
        });
    }

    #render() {
        const interactive = !this.#disabled && !this.#readOnly;

        // ratio — сколько градусов поворачивается штурвал на единицу значения.
        this.#body.style.transform = `rotate(${this.#value * this.#options.ratio}deg)`;
        this.#body.style.cursor = !interactive ? "default" : (this.#dragging ? "grabbing" : "grab");
        // Выключенный штурвал тускнеет. «Только смотреть» выглядит как обычный —
        // так удобно показывать чужой штурвал.
        this.element.style.opacity = this.#disabled ? "0.5" : "1";
        this.element.tabIndex = interactive ? 0 : -1;

        this.element.setAttribute("aria-valuenow", String(this.#value));
        this.element.setAttribute("aria-disabled", String(this.#disabled));
        this.element.setAttribute("aria-readonly", String(this.#readOnly));
        if (Number.isFinite(this.#min)) this.element.setAttribute("aria-valuemin", String(this.#min));
        if (Number.isFinite(this.#max)) this.element.setAttribute("aria-valuemax", String(this.#max));
    }

    // ---------- Указатель ----------

    #pointerAngle(event) {
        // Угол указателя относительно центра штурвала, в радианах.
        const rect = this.element.getBoundingClientRect();
        return Math.atan2(
            event.clientY - (rect.top + rect.height / 2),
            event.clientX - (rect.left + rect.width / 2)
        );
    }

    #onPointerDown(event) {
        if (this.#disabled || this.#readOnly || event.button !== 0) return;
        event.preventDefault();
        this.element.focus();
        this.element.setPointerCapture(event.pointerId);

        // Схватили штурвал на ходу — инерция или доводка останавливаются, а
        // начало прошлого движения не теряется: onChange сообщит путь целиком.
        this.#stopFrame();
        const continuing = this.#pending;
        if (!continuing) this.#valueAtStart = this.#value;
        this.#pending = true;

        this.#dragging = true;
        this.#lastAngle = this.#pointerAngle(event);
        this.#lastMoveTime = performance.now();
        this.#velocity = 0;
        this.#render();
        // Перехват — продолжение того же движения, второй onStart не нужен.
        if (!continuing) this.#options.onStart?.(this.#value);
    }

    #onPointerMove(event) {
        if (!this.#dragging) return;

        const angle = this.#pointerAngle(event);
        const wheelDelta = normalizeRadians(angle - this.#lastAngle) * 180 / Math.PI;
        const now = performance.now();
        const elapsed = Math.max((now - this.#lastMoveTime) / 1000, 1 / 240);
        this.#lastAngle = angle;
        this.#lastMoveTime = now;

        const valueDelta = wheelDelta / this.#options.ratio;
        // Сглаживаем скорость так же, как основной штурвал: шум событий указателя
        // иначе делал бы инерцию дёрганой.
        this.#velocity = this.#velocity * 0.65 + (valueDelta / elapsed) * 0.35;
        this.#move(valueDelta, "pointer");
    }

    #onPointerUp(event) {
        if (!this.#dragging) return;
        this.#dragging = false;
        if (this.element.hasPointerCapture(event.pointerId)) {
            this.element.releasePointerCapture(event.pointerId);
        }
        this.#render();

        // Если перед отпусканием указатель стоял на месте, крутить дальше нечего.
        const stillMoving = performance.now() - this.#lastMoveTime < 100;
        const wheelSpeed = Math.abs(this.#velocity * this.#options.ratio);
        if (this.#options.inertia && stillMoving && wheelSpeed >= INERTIA_START_SPEED) {
            this.#startInertia();
        } else {
            this.#settle();
        }
    }

    #cancelInteraction() {
        // Штурвал выключили посреди вращения: отпускаем его. onChange не
        // сообщаем — движение прервано, — но onEnd обязателен в паре с onStart.
        this.#dragging = false;
        this.#stopFrame();
        if (this.#pending) {
            this.#pending = false;
            this.#options.onEnd?.(this.#value);
        }
    }

    // ---------- Клавиши ----------

    #onKeyDown(event) {
        if (this.#disabled || this.#readOnly) return;

        // Shift — крупный шаг. Home/End — к пределам, если они есть и значение
        // не кольцевое (у кольца нет «края»).
        const step = event.shiftKey ? this.#options.largeStep : this.#options.step;
        let delta = null;
        if (event.key === "ArrowRight" || event.key === "ArrowUp") delta = step;
        else if (event.key === "ArrowLeft" || event.key === "ArrowDown") delta = -step;
        else if (event.key === "Home" && Number.isFinite(this.#min) && !this.#wraps) delta = this.#min - this.#value;
        else if (event.key === "End" && Number.isFinite(this.#max) && !this.#wraps) delta = this.#max - this.#value;
        if (delta === null) return;

        // Иначе стрелки прокрутят окно или переключат что-то в Foundry.
        event.preventDefault();
        event.stopPropagation();

        // Если штурвал ещё докручивался после отпускания, останавливаем его;
        // onChange сообщит путь от начала того движения.
        this.#stopFrame();
        const wasPending = this.#pending;
        const from = wasPending ? this.#valueAtStart : this.#value;
        this.#pending = false;

        // С фиксированными положениями клавиши переводят ровно на соседнее.
        const target = this.#snapped(this.#value + delta);
        this.#move(this.#distance(this.#value, target), "keyboard");
        if (this.#value !== from) this.#options.onChange?.(this.#value, { from });
        if (wasPending) this.#options.onEnd?.(this.#value);
    }

    // ---------- Инерция и доводка ----------

    #startInertia() {
        let lastTime = performance.now();
        const tick = (now) => {
            const elapsed = Math.min((now - lastTime) / 1000, 0.05);
            lastTime = now;

            const moved = this.#move(this.#velocity * elapsed, "inertia");
            this.#velocity *= Math.exp(-this.#options.friction * elapsed);

            // Остановка: упёрлись в предел или скорость упала до порога.
            const wheelSpeed = Math.abs(this.#velocity * this.#options.ratio);
            if (!moved || wheelSpeed < INERTIA_STOP_SPEED) {
                this.#frame = null;
                this.#settle();
                return;
            }
            this.#frame = requestAnimationFrame(tick);
        };
        this.#frame = requestAnimationFrame(tick);
    }

    #settle() {
        // После отпускания (или конца инерции) доводим до ближайшего
        // фиксированного положения, если они заданы, и только потом сообщаем
        // итог через onChange.
        const target = this.#snapped(this.#value);
        if (target !== this.#value) {
            this.#animateTo(target, { source: "snap", done: () => this.#finish() });
        } else {
            this.#finish();
        }
    }

    #finish() {
        this.#pending = false;
        if (this.#value !== this.#valueAtStart) {
            this.#options.onChange?.(this.#value, { from: this.#valueAtStart });
        }
        this.#options.onEnd?.(this.#value);
        if (this.#options.odometer) saveOdometer();
    }

    #animateTo(target, { source = "animation", silent = false, done = null } = {}) {
        // Плавное приближение: за каждый кадр проходим часть оставшегося пути.
        // Через ~0,3 с разница становится незаметной, и значение встаёт точно.
        let lastTime = performance.now();
        const tick = (now) => {
            const elapsed = Math.min((now - lastTime) / 1000, 0.05);
            lastTime = now;

            const remaining = this.#distance(this.#value, target);
            if (Math.abs(remaining) < 0.01) {
                this.#move(remaining, source, { silent });
                this.#value = target;
                this.#render();
                this.#frame = null;
                done?.();
                return;
            }
            this.#move(remaining * Math.min(1, elapsed * 12), source, { silent });
            this.#frame = requestAnimationFrame(tick);
        };
        this.#frame = requestAnimationFrame(tick);
    }

    #stopFrame() {
        if (this.#frame !== null) cancelAnimationFrame(this.#frame);
        this.#frame = null;
    }

    // ---------- Звук ----------

    #playSound(wheelDelta) {
        if (!this.#soundTemplate) return;
        this.#soundAccumulator += Math.abs(wheelDelta);
        const now = performance.now();
        if (this.#soundAccumulator < SOUND_STEP || now - this.#lastSoundTime < MIN_SOUND_INTERVAL) return;

        this.#lastSoundTime = now;
        this.#soundAccumulator %= SOUND_STEP;
        const clickSound = this.#soundTemplate.cloneNode();
        clickSound.volume = SOUND_VOLUME_MIN + Math.random() * SOUND_VOLUME_RANGE;
        clickSound.play().catch(() => {});
    }
}

// Объект, который получают другие модули. Только то, что нужно для встраивания.
const api = {
    // Вставить штурвал в элемент. Возвращает объект EmbeddedWheel.
    createWheel: (container, options) => new EmbeddedWheel(container, options),

    // Доступные скины: id и название — для выбора скина в чужом интерфейсе.
    getSkins: () => skins.map((skin) => ({ id: skin.id, label: getSkinLabel(skin) }))
};
