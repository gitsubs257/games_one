var statusElement = document.getElementById("status");
var progressElement = document.getElementById("progress");
var spinnerElement = document.getElementById('spinner');
var data_content;
var wasm_content;

const params = new URLSearchParams(window.location.search);

// Base URLs
// The engine binary requests /vcsky/ files by absolute URL; keep them same-origin.
const replaceFetch = (str) => str.replace(/^https?:\/\/[^/]+\/vcsky\//, "/vcsky/");
const replaceBR = "/vcbr/";

// Configurable mode - show settings UI before play
const configurableMode = params.get('configurable') === "1";

// Settings that can be configured via URL or UI
const CHEATS_KEY = 'vcsky.cheats';
const FPS_KEY = 'vcsky.maxFps';
const RES_KEY = 'vcsky.resolution';
const QUALITY_KEY = 'vcsky.quality';
const DPR_KEY = 'vcsky.renderScale';
const TOUCH_KEY = 'vcsky.touchMode';
const FULLSCREEN_KEY = 'vcsky.fullscreen';

const readStorage = (key, fallback = null) => {
    try {
        const val = localStorage.getItem(key);
        return val === null ? fallback : val;
    } catch {
        return fallback;
    }
};

const writeStorage = (key, value) => {
    try { localStorage.setItem(key, String(value)); } catch {}
};

const isNativeTouchDevice = () => {
    const mobileUa = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const iPadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    const coarse = window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(any-pointer: coarse)').matches;
    return (mobileUa || iPadOs) && (coarse || navigator.maxTouchPoints > 0);
};

let touchMode = params.get('touch') || readStorage(TOUCH_KEY, 'auto');
if (!['auto', 'on', 'off'].includes(touchMode)) touchMode = 'auto';

let qualityPreset = params.get('quality') || readStorage(QUALITY_KEY, 'auto');
if (!['auto', 'smooth', 'balanced', 'high'].includes(qualityPreset)) qualityPreset = 'auto';

let renderScaleMode = params.get('render_scale') || readStorage(DPR_KEY, 'auto');
if (!['auto', '0.5', '0.75', '1', 'native'].includes(renderScaleMode)) renderScaleMode = 'auto';

let isTouch = touchMode === 'on' ? true : touchMode === 'off' ? false : isNativeTouchDevice();
window.__vcIsTouch = isTouch;

let autoFullScreen = (() => {
    if (params.get('fullscreen') === '1') return true;
    if (params.get('fullscreen') === '0') return false;
    const stored = readStorage(FULLSCREEN_KEY, null);
    if (stored !== null) return stored === '1';
    return isTouch;
})();

let cheatsEnabled = params.get('cheats') === "1" || configurableMode || readStorage(CHEATS_KEY, '0') === '1';

let maxFPS = parseInt(params.get('max_fps')) || parseInt(readStorage(FPS_KEY, '0')) || 0;

function syncTouchModeState() {
    isTouch = touchMode === 'on' ? true : touchMode === 'off' ? false : isNativeTouchDevice();
    window.__vcIsTouch = isTouch;
    document.body.dataset.isTouch = isTouch ? '1' : '0';
}
syncTouchModeState();

// Guard pointer lock dynamically: when touch controls are active, pointer lock would
// pin emulated touch drags to 0,0. Preserve native pointer lock whenever touch is off.
const _nativeRequestPointerLock = Element.prototype.requestPointerLock;
if (_nativeRequestPointerLock) {
    Element.prototype.requestPointerLock = function (...args) {
        if (isTouch) return Promise.resolve?.();
        return _nativeRequestPointerLock.apply(this, args);
    };
}

function resolveEffectiveQuality() {
    if (qualityPreset !== 'auto') return qualityPreset;
    const cores = navigator.hardwareConcurrency || 8;
    const mem = navigator.deviceMemory || 8;
    if (isTouch) {
        return (cores <= 4 || mem <= 3) ? 'smooth' : 'balanced';
    }
    return (cores <= 4 || mem <= 4) ? 'balanced' : 'high';
}

window.__vcGetRenderScale = function getRenderScale() {
    const nativeDpr = Math.max(1, globalThis.devicePixelRatio || 1);
    if (renderScaleMode === 'native') return Math.min(nativeDpr, 3);
    if (renderScaleMode === '0.5' || renderScaleMode === '0.75' || renderScaleMode === '1') {
        return Number(renderScaleMode);
    }
    const q = resolveEffectiveQuality();
    if (q === 'smooth') return Math.min(nativeDpr, 1);
    if (q === 'balanced') return Math.min(nativeDpr, isTouch ? 1.25 : 1.5);
    return Math.min(nativeDpr, isTouch ? 1.5 : 2);
};

const QUALITY_PROFILES = {
    smooth: {
        DrawDistance: '1.000000',
        PedDensity: '0.800000',
        CarDensity: '0.800000',
        Trails: '0',
        PS2AlphaTest: '0',
        ColourFilter: '0',
        MotionBlur: '0',
        MultiSampling: '0',
        NeoRimLight: '0',
        NeoLightMaps: '0',
        NeoRoadGloss: '0',
    },
    balanced: {
        DrawDistance: '1.400000',
        PedDensity: '1.000000',
        CarDensity: '1.000000',
        Trails: '1',
        PS2AlphaTest: '1',
        ColourFilter: '2',
        MotionBlur: '0',
        MultiSampling: '0',
        NeoRimLight: '0',
        NeoLightMaps: '0',
        NeoRoadGloss: '0',
    },
    high: {
        DrawDistance: '1.800000',
        PedDensity: '1.200000',
        CarDensity: '1.200000',
        Trails: '1',
        PS2AlphaTest: '1',
        ColourFilter: '2',
        MotionBlur: '0',
        MultiSampling: '0',
        NeoRimLight: '0',
        NeoLightMaps: '0',
        NeoRoadGloss: '0',
    },
};

const textDecoder = new TextDecoder();
let haveOriginalGame = true;

async function resumeAudioContexts() {
    const seen = new Set();
    const contexts = [];
    const addCtx = (ctx) => {
        if (ctx && !seen.has(ctx)) {
            seen.add(ctx);
            contexts.push(ctx);
        }
    };

    addCtx(globalThis.Module?.SDL2?.audioContext);
    addCtx(globalThis.AL?.currentCtx?.audioCtx);
    if (globalThis.AL?.contexts) {
        for (const alCtx of Object.values(globalThis.AL.contexts)) {
            addCtx(alCtx?.audioCtx);
        }
    }

    for (const context of contexts) {
        if (context?.state === "suspended") {
            try {
                await context.resume();
            } catch (error) {
                console.warn("Audio resume failed:", error);
            }
        }
    }
}

document.addEventListener('pointerdown', () => { void resumeAudioContexts(); }, { capture: true, passive: true });
document.addEventListener('keydown', () => { void resumeAudioContexts(); }, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        void resumeAudioContexts();
    }
});

// The game data is English-only; the UI language (src/i18n) does not change it.
data_content = `${replaceBR}vc-sky-en-v6.data`;
const data_index = `${replaceBR}vc-sky-en-v6.json`;
wasm_content = 'engine/vc-sky-en-v6.wasm';

let precompiledWasmPromise = null;
function warmupEngine() {
    if (!precompiledWasmPromise) {
        const wasmUrl = wasm_content || "index.wasm";
        precompiledWasmPromise = (async () => {
            if (typeof WebAssembly.compileStreaming === "function") {
                try {
                    return await WebAssembly.compileStreaming(
                        fetch(wasmUrl, { credentials: "same-origin" })
                    );
                } catch (err) {
                    console.warn("[wasm] compileStreaming fallback:", err);
                }
            }
            const resp = await fetch(wasmUrl, { credentials: "same-origin" });
            if (!resp.ok) {
                throw new Error(`Failed to fetch WASM (${resp.status})`);
            }
            return WebAssembly.compile(await resp.arrayBuffer());
        })();
    }
    return precompiledWasmPromise;
}
window.__vcWarmupEngine = warmupEngine;

async function loadData() {
    // Package index, written by the converter/importer.
    const indexResponse = await fetch(data_index);
    if (!indexResponse.ok) {
        throw new Error(`Failed to load data index: ${indexResponse.status} ${indexResponse.url}`);
    }
    window.DATA_PACKAGE = await indexResponse.json();
    const dataSize = window.DATA_PACKAGE.remote_package_size;

    const response = await fetch(data_content);
    if (!response.ok) {
        throw new Error(`Failed to load data package: ${response.status} ${response.url}`);
    }

    const total = dataSize || Number(response.headers.get("Content-Length")) || 0;
    const reader = response.body.getReader();
    let receivedLength = 0;
    const chunks = [];
    let lastProgressUpdate = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        receivedLength += value.length;
        const now = performance.now();
        if (typeof setStatus === "function" && (now - lastProgressUpdate > 60)) {
            lastProgressUpdate = now;
            setStatus(`Downloading...(${Math.min(receivedLength, total)}/${total})`);
        }
    }
    if (typeof setStatus === "function") {
        setStatus(`Downloading...(${total}/${total})`);
    }
    const buffer = new Uint8Array(receivedLength);
    let position = 0;
    for (const chunk of chunks) {
        buffer.set(chunk, position);
        position += chunk.length;
    }
    return buffer;
}

async function startGame(e) {
    e.stopPropagation();
    await window.vcController?.connect();
    await resumeAudioContexts();

    if ((autoFullScreen || isTouch) && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {});
    }
    if (isTouch) {
        screen.orientation?.lock?.('landscape').catch(() => {});
    }

    document.querySelector('.start-container').style.display = 'none';
    document.querySelector('.disclaimer').style.display = 'none';
    document.querySelector('.developed-by').style.display = 'none';

    const loadingScreen = document.querySelector('.loading-screen');
    document.querySelector('.click-to-play').style.display = 'none';
    document.querySelector('.loader-container').style.display = "flex";
    loadingScreen.hidden = false;

    // Fetch & compile WASM simultaneously with downloading core game package
    const wasmPromise = warmupEngine();
    const [, dataBuffer] = await Promise.all([
        window.vcUserData?.prepareLaunch(),
        loadData(),
    ]);
    loadingScreen.hidden = true;
    loadGame(dataBuffer, wasmPromise);
}

function setStatus(text) {
    if (!text) {
        progressElement.hidden = true;
        spinnerElement.hidden = true;
        return;
    }
    const match = text.match(/(.+)\((\d+\.?\d*)\/(\d+)\)/);
    if (match) {
        const [current, total] = match.slice(2, 4).map(Number);
        const percent = total > 0 ? Math.min(100, (current / total * 100)).toFixed(0) : "0";
        statusElement.textContent = t("loader.downloadingPercent", { percent });
        progressElement.value = current;
        progressElement.max = total;
        progressElement.hidden = false;
        spinnerElement.hidden = false;
        const progressBarFill = spinnerElement.querySelector('.progress-bar-fill');
        if (progressBarFill) {
            progressBarFill.style.width = percent + '%';
        }
    } else {
        statusElement.textContent = text;
    }
}

function setIniKey(ini, key, val) {
    const re = new RegExp(`^${key}=.*$`, 'm');
    if (re.test(ini)) return ini.replace(re, `${key}=${val}`);
    return ini;
}

function resolveInitialResolution() {
    const preset = readStorage(RES_KEY, 'auto');
    if (preset && preset !== 'auto') {
        const [w, h] = preset.split('x').map(Number);
        if (w > 0 && h > 0) return { width: w, height: h, mode: 'fixed' };
    }
    const rawW = Math.max(320, Math.round(window.visualViewport?.width || window.innerWidth || document.documentElement.clientWidth || 1280));
    const rawH = Math.max(240, Math.round(window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight || 720));
    // Mobile always targets landscape aspect ratio even if launched briefly from portrait hold.
    const vpW = isTouch ? Math.max(rawW, rawH) : rawW;
    const vpH = isTouch ? Math.min(rawW, rawH) : rawH;
    const scale = window.__vcGetRenderScale();
    let w = vpW * scale;
    let h = vpH * scale;
    const maxCap = Math.min(1, 2560 / w, 1440 / h);
    w *= maxCap;
    h *= maxCap;
    const minBump = Math.max(1, 480 / Math.max(1, w), 270 / Math.max(1, h));
    w = Math.max(320, Math.round(w * minBump) & ~1);
    h = Math.max(240, Math.round(h * minBump) & ~1);
    return { width: w, height: h, mode: 'auto' };
}

function updateCanvasFit(targetWidth, targetHeight) {
    const canvas = document.getElementById('canvas');
    if (!canvas || !document.body.classList.contains('gameIsStarted')) return;
    const vw = window.visualViewport?.width || window.innerWidth || 1280;
    const vh = window.visualViewport?.height || window.innerHeight || 720;
    if (!targetWidth || !targetHeight) {
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.left = '0';
        canvas.style.top = '0';
        canvas.style.transform = 'none';
        return;
    }
    const targetAspect = targetWidth / targetHeight;
    const vpAspect = vw / vh;
    let cssW = vw;
    let cssH = vh;
    if (Math.abs(targetAspect - vpAspect) > 0.015) {
        if (vpAspect > targetAspect) {
            cssH = vh;
            cssW = Math.round(vh * targetAspect);
        } else {
            cssW = vw;
            cssH = Math.round(vw / targetAspect);
        }
    }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.style.left = '50%';
    canvas.style.top = '50%';
    canvas.style.transform = 'translate(-50%, -50%)';
}

function computeTouchDragDistance() {
    const shortEdge = Math.min(
        window.visualViewport?.width || window.innerWidth || 1280,
        window.visualViewport?.height || window.innerHeight || 720
    );
    return Math.round(Math.max(54, Math.min(100, shortEdge * 0.165)));
}

async function loadGame(data, wasmPromise) {
    const res = resolveInitialResolution();
    const effectiveQuality = resolveEffectiveQuality();
    const profile = QUALITY_PROFILES[effectiveQuality] || QUALITY_PROFILES.balanced;

    let gameIni = revc_ini;
    gameIni = setIniKey(gameIni, 'Width', res.width);
    gameIni = setIniKey(gameIni, 'Height', res.height);
    // Keep VSync=1 so SDL uses smooth browser rAF pacing while _fpsLimiter handles explicit caps.
    gameIni = setIniKey(gameIni, 'VSync', 1);
    gameIni = setIniKey(gameIni, 'FrameLimiter', maxFPS === 30 ? 1 : 0);
    for (const [k, v] of Object.entries(profile)) {
        gameIni = setIniKey(gameIni, k, v);
    }
    if (isTouch || window.vcController?.connected) {
        gameIni = setIniKey(gameIni, 'Method', 1);
    } else if (touchMode === 'off') {
        gameIni = setIniKey(gameIni, 'Method', 0);
    }

    var Module = {
        mainCalled: () => {
            try {
                Module.FS.unlink("/vc-assets/local/revc.ini");
                Module.FS.createDataFile("/vc-assets/local/revc.ini", 0, gameIni, gameIni.length);
            } catch (e) {
                console.error('mainCalled error:', e);
            }
        },
        syncRevcIni: () => {
            try {
                const path = Module.FS.lookupPath("/vc-assets/local/revc.ini");
                if (path && path.node && path.node.contents) {
                    localStorage.setItem('vcsky.revc.ini', textDecoder.decode(path.node.contents));
                }
            } catch (e) {
                console.error('syncRevcIni error:', e);
            }
        },
        preRun: [() => window.vcUserData?.installIntoFS(Module.FS)],
        postRun: [],
        print: (...args) => console.log(args.join(' ')),
        printErr: (...args) => console.error(args.join(' ')),
        getPreloadedPackage: () => {
            return data.buffer;
        },
        canvas: function () {
            const canvas = document.getElementById('canvas');
            canvas.addEventListener('webglcontextlost', (e) => {
                statusElement.textContent = t("loader.webglLost");
                e.preventDefault();
            });
            canvas.addEventListener('pointerdown', () => {
                resumeAudioContexts();
            });
            return canvas;
        }(),
        setStatus,
        totalDependencies: 0,
        monitorRunDependencies: (num) => {
            Module.totalDependencies = Math.max(Module.totalDependencies, num);
            Module.setStatus(`Preparing... (${Module.totalDependencies - num}/${Module.totalDependencies})`);
        },
        hotelMission: () => {
        },
    };
    Module.log = Module.print;
    Module.instantiateWasm = async (info, receiveInstance) => {
        const compiled = await (wasmPromise || warmupEngine());
        const instance = await WebAssembly.instantiate(compiled, info);
        return receiveInstance(instance, compiled);
    };
    window.onerror = (message) => {
        Module.setStatus(t("errors.generic", { message }));
        spinnerElement.hidden = true;
    };
    Module.arguments = window.location.search
        .slice(1)
        .split('&')
        .filter(Boolean)
        .map(decodeURIComponent);
    window.onbeforeunload = function (event) {
        event.preventDefault();
        return '';
    };

    window.Module = Module;
    const script = document.createElement('script');
    script.async = true;
    script.addEventListener('load', () => {
        resumeAudioContexts();
    });
    script.src = 'index.js';
    document.body.appendChild(script);

    document.body.classList.add('gameIsStarted');
    updateCanvasFit(res.width, res.height);

    const onViewportChange = () => updateCanvasFit(res.width, res.height);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    window.visualViewport?.addEventListener('resize', onViewportChange);

    const hudFullscreenBtn = document.getElementById('hud-fullscreen-btn');
    if (hudFullscreenBtn) {
        const syncFsBtnState = () => {
            hudFullscreenBtn.classList.toggle('active', Boolean(document.fullscreenElement));
        };
        document.addEventListener('fullscreenchange', () => {
            syncFsBtnState();
            onViewportChange();
        });
        hudFullscreenBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            if (document.fullscreenElement) {
                await document.exitFullscreen?.().catch(() => {});
            } else {
                await document.documentElement.requestFullscreen?.().catch(() => {});
                if (isTouch) {
                    screen.orientation?.lock?.('landscape').catch(() => {});
                }
            }
        });
        syncFsBtnState();
    }

    const emulator = new GamepadEmulator();
    window.vcController?.attach(emulator);
    if (!isTouch) return;
    const gamepad = emulator.AddEmulatedGamepad(0, true);
    const gamepadEmulatorConfig = {
        directions: { up: true, down: true, left: true, right: true },
        dragDistance: computeTouchDragDistance(),
        tapTarget: move,
        lockTargetWhilePressed: true,
        xAxisIndex: 0,
        yAxisIndex: 1,
        swapAxes: false,
        invertX: false,
        invertY: false,
    };
    emulator.AddDisplayJoystickEventListeners(0, [gamepadEmulatorConfig]);
    const gamepadEmulatorConfig1 = {
        directions: { up: true, down: true, left: true, right: true },
        dragDistance: computeTouchDragDistance(),
        tapTarget: look,
        lockTargetWhilePressed: true,
        xAxisIndex: 2,
        yAxisIndex: 3,
        swapAxes: false,
        invertX: false,
        invertY: false,
    };
    emulator.AddDisplayJoystickEventListeners(0, [gamepadEmulatorConfig1]);

    const updateStickDrag = () => {
        const dist = computeTouchDragDistance();
        gamepadEmulatorConfig.dragDistance = dist;
        gamepadEmulatorConfig1.dragDistance = dist;
    };
    window.addEventListener('resize', updateStickDrag);
    window.addEventListener('orientationchange', updateStickDrag);

    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 9,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.menu'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 3,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.car.getIn'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 0,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.run'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 1,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.fist'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 5,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.drift'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 2,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.jump'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 4,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.mobile'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 11,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.job'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 4,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.radio'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 7,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.weapon'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 8,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.camera'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 10,
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.horn'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 7,
        buttonIndexes: [1, 7],
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.fireRight'),
    }]);
    emulator.AddDisplayButtonEventListeners(0, [{
        buttonIndex: 6,
        buttonIndexes: [1, 6],
        lockTargetWhilePressed: false,
        tapTarget: document.querySelector('.touch-control.fireLeft'),
    }]);
}

const enableCheatsCheckbox = document.getElementById('enable-cheats');
if (enableCheatsCheckbox) {
    enableCheatsCheckbox.checked = cheatsEnabled;
    enableCheatsCheckbox.addEventListener('change', (e) => {
        cheatsEnabled = e.target.checked;
        writeStorage(CHEATS_KEY, cheatsEnabled ? '1' : '0');
    });
}

const enableFullscreenCheckbox = document.getElementById('enable-fullscreen');
if (enableFullscreenCheckbox) {
    enableFullscreenCheckbox.checked = autoFullScreen;
    enableFullscreenCheckbox.addEventListener('change', (e) => {
        autoFullScreen = e.target.checked;
        writeStorage(FULLSCREEN_KEY, autoFullScreen ? '1' : '0');
    });
}

const fpsCapSelect = document.getElementById('fps-cap-select');
if (fpsCapSelect) {
    fpsCapSelect.value = String(maxFPS);
    fpsCapSelect.addEventListener('change', (e) => {
        maxFPS = parseInt(e.target.value) || 0;
        writeStorage(FPS_KEY, String(maxFPS));
    });
}

const resolutionSelect = document.getElementById('resolution-select');
if (resolutionSelect) {
    resolutionSelect.value = readStorage(RES_KEY, 'auto');
    resolutionSelect.addEventListener('change', (e) => {
        writeStorage(RES_KEY, e.target.value);
    });
}

const qualitySelect = document.getElementById('quality-select');
if (qualitySelect) {
    qualitySelect.value = qualityPreset;
    qualitySelect.addEventListener('change', (e) => {
        qualityPreset = e.target.value;
        writeStorage(QUALITY_KEY, qualityPreset);
    });
}

const dprSelect = document.getElementById('dpr-select');
if (dprSelect) {
    dprSelect.value = renderScaleMode;
    dprSelect.addEventListener('change', (e) => {
        renderScaleMode = e.target.value;
        writeStorage(DPR_KEY, renderScaleMode);
    });
}

const touchModeSelect = document.getElementById('touch-mode-select');
if (touchModeSelect) {
    touchModeSelect.value = touchMode;
    touchModeSelect.addEventListener('change', (e) => {
        touchMode = e.target.value;
        writeStorage(TOUCH_KEY, touchMode);
        syncTouchModeState();
        if (readStorage(FULLSCREEN_KEY, null) === null) {
            autoFullScreen = isTouch;
            if (enableFullscreenCheckbox) enableFullscreenCheckbox.checked = autoFullScreen;
        }
    });
}

const resetSettingsBtn = document.getElementById('reset-settings-btn');
if (resetSettingsBtn) {
    resetSettingsBtn.addEventListener('click', () => {
        for (const key of [CHEATS_KEY, FPS_KEY, RES_KEY, QUALITY_KEY, DPR_KEY, TOUCH_KEY, FULLSCREEN_KEY, 'vcsky.revc.ini']) {
            try { localStorage.removeItem(key); } catch {}
        }
        qualityPreset = 'auto';
        renderScaleMode = 'auto';
        touchMode = 'auto';
        maxFPS = 0;
        cheatsEnabled = params.get('cheats') === '1' || configurableMode;
        syncTouchModeState();
        autoFullScreen = isTouch || params.get('fullscreen') === '1';

        if (qualitySelect) qualitySelect.value = qualityPreset;
        if (resolutionSelect) resolutionSelect.value = 'auto';
        if (dprSelect) dprSelect.value = renderScaleMode;
        if (fpsCapSelect) fpsCapSelect.value = '0';
        if (touchModeSelect) touchModeSelect.value = touchMode;
        if (enableFullscreenCheckbox) enableFullscreenCheckbox.checked = autoFullScreen;
        if (enableCheatsCheckbox) enableCheatsCheckbox.checked = cheatsEnabled;
    });
}

const clickToPlay = document.querySelector('.click-to-play');
const clickLink = clickToPlay.querySelector('button');
clickToPlay.addEventListener('click', (e) => {
    if (clickLink.disabled || window.__gtaGameReady !== true) {
        return;
    }
    if (e.target === clickToPlay || e.target === clickLink) {
        startGame(e);
    }
});

// Wires up window.syncfs, which public/modules/fs.js calls into for save-game
// persistence to IndexedDB (see FS.syncfs -> IDBFS.syncfs -> window.syncfs).
wrapIDBFS(console.log);

const clickToPlayButton = document.getElementById('click-to-play-button');
if (!window.__gtaGameReady) {
    clickToPlayButton.classList.add('disabled');
    clickToPlayButton.disabled = true;
}

const revc_iniDefault = `
[VideoMode]
Width=1280
Height=720
Depth=32
Subsystem=0
Windowed=0
[Controller]
HeadBob1stPerson=0
HorizantalMouseSens=0.002500
InvertMouseVertically=1
DisableMouseSteering=1
Vibration=0
Method=${isTouch ? '1' : '0'}
InvertPad=0
JoystickName=
PadButtonsInited=0
[Audio]
SfxVolume=36
MusicVolume=37
MP3BoostVolume=0
Radio=0
SpeakerType=0
Provider=0
DynamicAcoustics=1
[Display]
Brightness=256
DrawDistance=1.800000
Subtitles=0
ShowHud=1
RadarMode=0
ShowLegends=0
PedDensity=1.200000
CarDensity=1.200000
CutsceneBorders=1
FreeCam=0
[Graphics]
AspectRatio=0
VSync=1
Trails=1
FrameLimiter=0
MultiSampling=0
IslandLoading=0
PS2AlphaTest=1
ColourFilter=2
MotionBlur=0
VehiclePipeline=0
NeoRimLight=0
NeoLightMaps=0
NeoRoadGloss=0
[General]
SkinFile=$$""
Language=0
DrawVersionText=0
NoMovies=0
[CustomPipesValues]
PostFXIntensity=1.000000
NeoVehicleShininess=1.000000
NeoVehicleSpecularity=1.000000
RimlightMult=1.000000
LightmapMult=1.000000
GlossMult=1.000000
[Rendering]
BackfaceCulling=1
NewRenderer=1
[Draw]
ProperScaling=1
FixRadar=1
FixSprites=1
[Bindings]
PED_FIREWEAPON=mouse:LEFT,2ndKbd:PAD5
PED_CYCLE_WEAPON_RIGHT=2ndKbd:PADENTER,mouse:WHLDOWN,kbd:E
PED_CYCLE_WEAPON_LEFT=kbd:PADDEL,mouse:WHLUP,2ndKbd:Q
GO_FORWARD=kbd:UP,2ndKbd:W
GO_BACK=kbd:DOWN,2ndKbd:S
GO_LEFT=2ndKbd:A,kbd:LEFT
GO_RIGHT=kbd:RIGHT,2ndKbd:D
PED_SNIPER_ZOOM_IN=kbd:PGUP,2ndKbd:Z,mouse:WHLUP
PED_SNIPER_ZOOM_OUT=kbd:PGDN,2ndKbd:X,mouse:WHLDOWN
VEHICLE_ENTER_EXIT=kbd:ENTER,2ndKbd:F
CAMERA_CHANGE_VIEW_ALL_SITUATIONS=kbd:HOME,2ndKbd:V
PED_JUMPING=kbd:RCTRL,2ndKbd:SPC
PED_SPRINT=2ndKbd:LSHIFT,kbd:RSHIFT
PED_LOOKBEHIND=2ndKbd:CAPSLK,mouse:MIDDLE,kbd:PADINS
PED_DUCK=kbd:C
PED_ANSWER_PHONE=kbd:TAB
VEHICLE_FIREWEAPON=kbd:PADINS,2ndKbd:LCTRL,mouse:LEFT
VEHICLE_ACCELERATE=2ndKbd:W
VEHICLE_BRAKE=2ndKbd:S
VEHICLE_CHANGE_RADIO_STATION=kbd:INS,2ndKbd:R
VEHICLE_HORN=2ndKbd:LSHIFT,kbd:RSHIFT
TOGGLE_SUBMISSIONS=kbd:PLUS,2ndKbd:CAPSLK
VEHICLE_HANDBRAKE=kbd:RCTRL,2ndKbd:SPC,mouse:RIGHT
PED_1RST_PERSON_LOOK_LEFT=kbd:PADLEFT
PED_1RST_PERSON_LOOK_RIGHT=kbd:PADHOME
VEHICLE_LOOKLEFT=kbd:PADEND,2ndKbd:Q
VEHICLE_LOOKRIGHT=kbd:PADDOWN,2ndKbd:E
VEHICLE_LOOKBEHIND=mouse:MIDDLE
VEHICLE_TURRETLEFT=kbd:PADLEFT
VEHICLE_TURRETRIGHT=kbd:PAD5
VEHICLE_TURRETUP=kbd:PADPGUP,2ndKbd:UP
VEHICLE_TURRETDOWN=kbd:PADRIGHT,2ndKbd:DOWN
PED_CYCLE_TARGET_LEFT=kbd:[,2ndKbd:PADEND
PED_CYCLE_TARGET_RIGHT=2ndKbd:],kbd:PADDOWN
PED_CENTER_CAMERA_BEHIND_PLAYER=kbd:#
PED_LOCK_TARGET=kbd:DEL,mouse:RIGHT,2ndKbd:PADRIGHT
NETWORK_TALK=kbd:T
PED_1RST_PERSON_LOOK_UP=kbd:PADPGUP
PED_1RST_PERSON_LOOK_DOWN=kbd:PADUP
_CONTROLLERACTION_36=
TOGGLE_DPAD=
SWITCH_DEBUG_CAM_ON=
TAKE_SCREEN_SHOT=
SHOW_MOUSE_POINTER_TOGGLE=
UNKNOWN_ACTION=

`;

const revc_ini = (() => {
    const cached = localStorage.getItem('vcsky.revc.ini');
    if (cached) {
        return cached;
    }
    return revc_iniDefault;
})();

// Configurable mode UI
if (configurableMode) {
    const configPanel = document.getElementById('config-panel');
    const configCheats = document.getElementById('config-cheats');
    const configFullscreen = document.getElementById('config-fullscreen');
    const configMaxFps = document.getElementById('config-max-fps');

    if (configPanel && configCheats && configFullscreen && configMaxFps) {
        configPanel.style.display = 'block';
        configCheats.checked = cheatsEnabled;
        configFullscreen.checked = autoFullScreen;
        configMaxFps.value = maxFPS;

        configCheats.addEventListener('change', (e) => {
            cheatsEnabled = e.target.checked;
        });

        configFullscreen.addEventListener('change', (e) => {
            autoFullScreen = e.target.checked;
        });

        configMaxFps.addEventListener('input', (e) => {
            maxFPS = parseInt(e.target.value) || 0;
        });
    }
}
