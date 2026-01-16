
// --- HTML 元素获取 ---
const fileInput = document.getElementById('fileInput');
const playPauseButton = document.getElementById('playPauseButton');
const displayLengthSlider = document.getElementById('displayLengthSlider');
const displayLengthValue = document.getElementById('displayLengthValue');
const speedThresholdSlider = document.getElementById('speedThresholdSlider');
const speedThresholdValue = document.getElementById('speedThresholdValue');
const lineColorPicker = document.getElementById('lineColorPicker');
const canvasBgColorPicker = document.getElementById('canvasBgColorPicker');
const gridToggle = document.getElementById('gridToggle');
const progressBar = document.getElementById('progressBar');
const canvas = document.getElementById('lissajousCanvas');
const ctx = canvas.getContext('2d');
const audioDetailsDiv = document.getElementById('audioDetails');
const playStatusDiv = document.getElementById('playStatus');
const errorDiv = document.getElementById('errorMessage');
const lineAlphaSlider = document.getElementById('lineAlphaSlider');
const lineAlphaValue = document.getElementById('lineAlphaValue');
const lineWidthSlider = document.getElementById('lineWidthSlider');
const lineWidthValue = document.getElementById('lineWidthValue');


// --- Web Audio API 及状态变量 ---
let audioContext;
let decodedAudioBuffer = null;
let audioWorkletNode = null;
let sourceNode = null;
let isPlaying = false;
let animationFrameId = null;
let playbackStartTime = 0;
let lastPlaybackPositionBeforePause = 0;
let isBusyStartingAudio = false; // 防并发标志

const appVariables = {
    lineAlpha: parseFloat(lineAlphaSlider.value),
    lineWidth: parseFloat(lineWidthSlider.value)
};

lineAlphaSlider.addEventListener('input', () => {
    appVariables.lineAlpha = parseFloat(lineAlphaSlider.value);
    lineAlphaValue.textContent = lineAlphaSlider.value;
});

lineWidthSlider.addEventListener('input', () => {
    appVariables.lineWidth = parseFloat(lineWidthSlider.value);
    lineWidthValue.textContent = lineWidthSlider.value;
});


// --- AudioWorklet 处理器代码 (作为字符串) ---
const lissajousProcessorString = `
class LissajousProcessor extends AudioWorkletProcessor {
    constructor() { super(); }
    process(inputs, outputs, parameters) {
        const input = inputs[0]; const output = outputs[0];
        if (input && input.length > 0 && input[0] && input[0].length > 0) {
            const leftChannel = input[0];
            const rightChannel = input.length > 1 ? input[1] : leftChannel;
            const interleavedData = new Float32Array(leftChannel.length * 2);
            for (let i = 0; i < leftChannel.length; i++) {
                interleavedData[i * 2] = leftChannel[i];
                interleavedData[i * 2 + 1] = rightChannel[i];
            }
            this.port.postMessage(interleavedData, [interleavedData.buffer]);
            for (let channel = 0; channel < output.length; ++channel) {
                const outputChannelData = output[channel];
                const inputChannelData = input[channel < input.length ? channel : 0] || input[0];
                if (inputChannelData) outputChannelData.set(inputChannelData);
            }
        }
        return true;
    }
}
registerProcessor('lissajous-processor', LissajousProcessor);
`;

// --- 颜色转换辅助函数 (同前) ---
function hexToRgb(hex) { /* ... */
    let r = 0, g = 0, b = 0;
    if (hex.length === 4) {
        r = parseInt(hex[1] + hex[1], 16); g = parseInt(hex[2] + hex[2], 16); b = parseInt(hex[3] + hex[3], 16);
    } else if (hex.length === 7) { r = parseInt(hex[1] + hex[2], 16); g = parseInt(hex[3] + hex[4], 16); b = parseInt(hex[5] + hex[6], 16); }
    return { r, g, b };
}
function rgbToHsl(r, g, b) { /* ... */
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; } else {
        const d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        } h /= 6;
    } return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

// --- 初始化和事件监听 ---
function initAudioContext() { /* ... (同前) ... */
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        if (audioContext.state === 'suspended') audioContext.resume();
    }
}

fileInput.addEventListener('change', handleFileSelect);
playPauseButton.addEventListener('click', togglePlayPause);
progressBar.addEventListener('input', handleProgressDrag);
displayLengthSlider.addEventListener('input', () => { /* ... (同前) ... */
    const newLength = parseInt(displayLengthSlider.value, 10); displayLengthValue.textContent = newLength;
    while (sampleBuffer.length > newLength) sampleBuffer.shift(); if (newLength === 0) sampleBuffer = [];
});
speedThresholdSlider.addEventListener('input', () => { /* ... (同前) ... */
    speedThresholdValue.textContent = parseFloat(speedThresholdSlider.value).toFixed(2);
});


async function handleFileSelect(event) { /* ... (同前，确保 lastPlaybackPositionBeforePause = 0;) ... */
    const file = event.target.files[0];
    if (!file) { playStatusDiv.textContent = '未选择文件。'; return; }
    initAudioContext();
    playStatusDiv.textContent = `正在加载: ${file.name}...`; errorDiv.textContent = '';
    playPauseButton.disabled = true; playPauseButton.textContent = '加载中';

    await stopAudio(true, false); // 等待旧音频彻底停止
    sampleBuffer = [];
    lastPlaybackPositionBeforePause = 0;
    if (progressBar) { progressBar.value = 0; progressBar.disabled = true; }
    audioDetailsDiv.textContent = '正在分析音频...';

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            playStatusDiv.textContent = '文件读取完毕，正在解码...';
            decodedAudioBuffer = await audioContext.decodeAudioData(e.target.result);
            audioDetailsDiv.textContent = `采样率: ${decodedAudioBuffer.sampleRate} Hz, 声道: ${decodedAudioBuffer.numberOfChannels}, 时长: ${decodedAudioBuffer.duration.toFixed(2)}s`;
            playStatusDiv.textContent = '解码成功！请点击播放。';
            if (decodedAudioBuffer.numberOfChannels === 0) { errorDiv.textContent = '错误：音频无声道数据。'; decodedAudioBuffer = null; return; }
            playPauseButton.disabled = false; playPauseButton.textContent = '播放';
            progressBar.disabled = false; isPlaying = false;
        } catch (err) {
            console.error("解码出错:", err); errorDiv.textContent = `解码失败: ${err.message}.`;
            audioDetailsDiv.textContent = '音频信息加载失败。'; decodedAudioBuffer = null; playPauseButton.textContent = '播放';
        }
    };
    reader.onerror = () => { errorDiv.textContent = '读取文件出错。'; playPauseButton.textContent = '播放'; audioDetailsDiv.textContent = '音频信息加载失败。'; };
    reader.readAsArrayBuffer(file);
}

function handleProgressDrag() {
    if (!decodedAudioBuffer || !audioContext || isBusyStartingAudio) return; // 如果正在忙，忽略拖动

    const newTime = (parseFloat(progressBar.value) / parseFloat(progressBar.max)) * decodedAudioBuffer.duration;
    lastPlaybackPositionBeforePause = newTime;
    playStatusDiv.textContent = `跳转到: ${newTime.toFixed(2)}s...`;

    // 无论当前是否播放，都尝试停止并从新位置开始 (如果之前实现是这样，保持一致)
    // 或者更细致：如果isPlaying，则stop后start；如果不是，则只更新lastPlaybackPosition，等待用户按播放
    // 当前实现是拖动即播，我们保持这个行为，但要确保 stopAudio 是异步的或 startAudio 等待它完成

    // 为了避免在stopAudio未完成时就调用startAudio，我们将stopAudio改为返回Promise
    // 或者使用 isBusyStartingAudio 标志位来控制。这里 isBusyStartingAudio 已在顶部检查。
    stopAudio(true, false).then(() => { // 确保停止操作完成后再开始新的
        startAudio(newTime);
    });
}

// stopAudio 现在返回一个 Promise，确保操作完成
async function stopAudio(manualStop = true, updateMainUI = true) {
    if (isBusyStartingAudio && manualStop) { // 如果正在启动中被要求停止，等待启动完成后再评估 (或直接标记需要停止)
        // console.warn("音频正在启动，停止请求已记录"); 
        // 这里的逻辑可以更复杂，例如设置一个 "pendingStop" 标志
        // 为简单起见，目前依赖 isBusyStartingAudio 来防止大部分并发问题
    }

    isPlaying = false; // 立即设置状态，即使节点清理需要一点时间

    if (sourceNode) {
        sourceNode.onended = null;
        try { sourceNode.stop(0); } catch (e) { /* console.warn("旧 sourceNode 停止时出错:", e); */ }
        sourceNode.disconnect();
        sourceNode = null;
    }
    if (audioWorkletNode) {
        audioWorkletNode.disconnect();
        if (audioWorkletNode.port) { // 确保 port 存在再尝试清理
            audioWorkletNode.port.onmessage = null; // 清理消息回调
            // audioWorkletNode.port.close(); // 可选，如果AudioWorkletProcessor支持
        }
        audioWorkletNode = null;
    }

    if (manualStop && updateMainUI) {
        playPauseButton.textContent = '播放';
    }
    // 对于 stopAudio，它主要是同步清理引用和调用停止方法。
    // Web Audio API 的 stop() 是异步执行的，但我们已移除引用，后续不会干扰。
    // 所以这里可以不返回 Promise，除非有其他异步清理。
}


async function startAudio(offset = 0) {
    if (isBusyStartingAudio) {
        console.warn("请求过于频繁：音频系统正在初始化。");
        return;
    }
    if (!decodedAudioBuffer || !audioContext) return;

    isBusyStartingAudio = true; // 设置繁忙状态

    try {
        // 彻底停止并清理之前的任何音频节点 (这是关键修复点)
        await stopAudio(false, false); // 确保之前的完全停掉，不更新主UI

        if (audioContext.state === 'suspended') await audioContext.resume();

        const processorBlob = new Blob([lissajousProcessorString], { type: 'application/javascript' });
        const processorURL = URL.createObjectURL(processorBlob);
        await audioContext.audioWorklet.addModule(processorURL); // 这是主要的异步点

        audioWorkletNode = new AudioWorkletNode(audioContext, 'lissajous-processor');
        audioWorkletNode.port.onmessage = (event) => { /* ... (同前) ... */
            const newSamplesInterleaved = event.data;
            const desiredLength = parseInt(displayLengthSlider.value, 10);
            for (let i = 0; i < newSamplesInterleaved.length; i += 2) {
                if (sampleBuffer.length >= desiredLength && desiredLength > 0) sampleBuffer.shift();
                if (desiredLength > 0) sampleBuffer.push({ l: newSamplesInterleaved[i], r: newSamplesInterleaved[i + 1] });
            }
            while (sampleBuffer.length > desiredLength && desiredLength > 0) sampleBuffer.shift();
            if (desiredLength === 0) sampleBuffer = [];
        };

        sourceNode = audioContext.createBufferSource();
        sourceNode.buffer = decodedAudioBuffer;
        sourceNode.connect(audioWorkletNode).connect(audioContext.destination);

        sourceNode.onended = () => {
            // 只有当 onended 是自然发生 (isPlaying 仍为true) 且 sourceNode 还是当前的 sourceNode 时才处理
            // isPlaying 会在 stopAudio 中被设为 false，所以这里可以用来判断是否是自然结束
            const wasActuallyPlaying = isPlaying;
            // stopAudio(false); // stopAudio 应该在外部调用或这里只做状态清理
            isPlaying = false; // 直接在这里更新状态

            if (wasActuallyPlaying && sourceNode) { // sourceNode 检查是为了防止旧的 onended 触发
                playPauseButton.textContent = '播放';
                playStatusDiv.textContent = '播放结束。';
                if (progressBar) progressBar.value = progressBar.max;
                lastPlaybackPositionBeforePause = 0;
            }
        };

        const validOffset = Math.max(0, Math.min(offset, decodedAudioBuffer.duration - 0.001));
        playbackStartTime = audioContext.currentTime - validOffset;
        sourceNode.start(0, validOffset);

        isPlaying = true;
        playPauseButton.textContent = '暂停';
        playStatusDiv.textContent = '正在播放...';
        if (!animationFrameId) startAnimationLoop();

    } catch (e) {
        errorDiv.textContent = '启动音频失败: ' + e.message; console.error(e);
        isPlaying = false; playPauseButton.textContent = '播放';
    } finally {
        isBusyStartingAudio = false; // 确保在所有路径都解除繁忙状态
    }
}

function togglePlayPause() { /* ... (逻辑微调，确保调用改造后的 stopAudio/startAudio) ... */
    if (!decodedAudioBuffer) { playStatusDiv.textContent = '请先选择并加载音频文件。'; return; }
    initAudioContext();

    if (isPlaying) {
        if (audioContext && decodedAudioBuffer) {
            lastPlaybackPositionBeforePause = Math.max(0, audioContext.currentTime - playbackStartTime);
            lastPlaybackPositionBeforePause = Math.min(lastPlaybackPositionBeforePause, decodedAudioBuffer.duration);
        }
        stopAudio(true, true).then(() => { // 假设 stopAudio 返回 promise，或直接调用
            playStatusDiv.textContent = `已暂停于: ${lastPlaybackPositionBeforePause.toFixed(2)}s`;
        });
    } else {
        startAudio(lastPlaybackPositionBeforePause);
    }
}

function startAnimationLoop() { /* ... (同前) ... */
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    function animate() {
        if (isPlaying && decodedAudioBuffer && sourceNode && audioContext && !isBusyStartingAudio) { // 增加!isBusyStartingAudio检查
            const elapsedTime = audioContext.currentTime - playbackStartTime;
            if (elapsedTime >= 0 && decodedAudioBuffer.duration > 0) {
                const progressRatio = Math.min(elapsedTime / decodedAudioBuffer.duration, 1);
                if (document.activeElement !== progressBar) { // 只有当用户没在拖动时才程序化更新
                    // progressBar.value = progressRatio * progressBar.max; 
                    //  input 事件会自己更新value，这里主要是为了播放时实时更新
                    //  为避免冲突，可以只在非拖动时更新，或允许一定误差
                }
                progressBar.value = progressRatio * progressBar.max; // 保持更新，拖动时用户输入优先
            }
        }
        drawLissajous();
        animationFrameId = requestAnimationFrame(animate);
    }
    animate();
}

const MIN_SPEED = 0;
const MAX_SPEED = 0.1;

function drawLissajous() {
    const bgColor = canvasBgColorPicker.value; // 获取背景色
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height); // 用背景色填充画布

    const showGrid = gridToggle.checked; // 获取网格开关状态
    const padding = 20; // 与之前一致的内边距

    if (showGrid) {
        ctx.strokeStyle = 'rgba(128, 128, 128, 0.3)'; // 网格线颜色
        ctx.lineWidth = 0.5;
        const numLines = 10; // 主网格线条数 (不包括边缘)
        const stepX = (canvas.width - 2 * padding) / numLines;
        const stepY = (canvas.height - 2 * padding) / numLines;

        for (let i = 1; i < numLines; i++) { // 横向网格线
            const yPos = padding + i * stepY;
            ctx.beginPath(); ctx.moveTo(padding, yPos); ctx.lineTo(canvas.width - padding, yPos); ctx.stroke();
        }
        for (let i = 1; i < numLines; i++) { // 纵向网格线
            const xPos = padding + i * stepX;
            ctx.beginPath(); ctx.moveTo(xPos, padding); ctx.lineTo(xPos, canvas.height - padding); ctx.stroke();
        }
        // 中心十字线 (更明显一点)
        ctx.strokeStyle = 'rgba(150, 150, 150, 0.4)';
        ctx.lineWidth = 0.75;
        ctx.beginPath(); ctx.moveTo(canvas.width / 2, padding); ctx.lineTo(canvas.width / 2, canvas.height - padding); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padding, canvas.height / 2); ctx.lineTo(canvas.width - padding, canvas.height / 2); ctx.stroke();
    }

    // --- 后续绘制莉萨如图线条的逻辑 (同前，确保在此之后绘制) ---
    const pointsToDraw = sampleBuffer;
    if (!pointsToDraw || pointsToDraw.length < 2) return;

    // 计算画布大小
    const plotWidth = canvas.width - 2 * padding;
    const plotHeight = canvas.height - 2 * padding;
    const currentSpeedThreshold = parseFloat(speedThresholdSlider.value);
    const selectedHexColor = lineColorPicker.value;
    const baseRgbColor = hexToRgb(selectedHexColor);

    let prevX = padding + (pointsToDraw[0].l * 0.5 + 0.5) * plotWidth;
    let prevY = padding + (1 - (pointsToDraw[0].r * 0.5 + 0.5)) * plotHeight;

    for (let i = 1; i < pointsToDraw.length; i++) {
        const currentX = padding + (pointsToDraw[i].l * 0.5 + 0.5) * plotWidth;
        const currentY = padding + (1 - (pointsToDraw[i].r * 0.5 + 0.5)) * plotHeight;
        const dx = pointsToDraw[i].l - pointsToDraw[i - 1].l;
        const dy = pointsToDraw[i].r - pointsToDraw[i - 1].r;
        const speed = Math.sqrt(dx * dx + dy * dy);
        const normalizedSpeed = Math.min(Math.max((speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED), 0), 0.99); // 0.99是为了避免透明度为0线条直接没了

        if (normalizedSpeed > currentSpeedThreshold) {
            prevX = currentX;
            prevY = currentY;
            continue;
        }

        ctx.strokeStyle = `rgba(${baseRgbColor.r}, ${baseRgbColor.g}, ${baseRgbColor.b}, ${appVariables.lineAlpha * (1 - normalizedSpeed)})`;
        ctx.lineWidth = appVariables.lineWidth;

        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(currentX, currentY);
        ctx.stroke();
        prevX = currentX;
        prevY = currentY;
    }
}

// --- 页面初始化 ---
displayLengthValue.textContent = displayLengthSlider.value;
speedThresholdValue.textContent = parseFloat(speedThresholdSlider.value).toFixed(2);
progressBar.disabled = true;
startAnimationLoop();
playStatusDiv.textContent = '请选择一个音频文件开始。';
// 初始化画布背景色
if (canvasBgColorPicker.value && ctx) {
    ctx.fillStyle = canvasBgColorPicker.value;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
}

