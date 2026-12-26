// The only file that touches the SmartSpectra SDK. It runs headless in this
// Node process: the SDK opens the camera itself, so no browser ever does.
import sdkModule from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';

const {
  SmartSpectraSDK, CameraSelection, MetricType, PixelFormat, SmartSpectraErrorCode,
  breathingMetrics, cardioMetrics,
} = sdkModule;

const PREVIEW_W = 192;
const PREVIEW_H = 108;

const ERROR_TEXT = {
  [SmartSpectraErrorCode.kAuthenticationFailed]: 'SmartSpectra rejected the API key',
  [SmartSpectraErrorCode.kCreditExhausted]: 'SmartSpectra account is out of credits',
  [SmartSpectraErrorCode.kNetworkError]: 'cannot reach SmartSpectra, check the network',
  [SmartSpectraErrorCode.kInputUnavailable]: 'camera unavailable or in use by another app',
  [SmartSpectraErrorCode.kMetricNotAuthorized]: 'this API key does not include a metric Airlock needs',
  [SmartSpectraErrorCode.kSustainedLowFrameRate]: 'camera frame rate too low, add light',
};

export const listCameras = () => SmartSpectraSDK.availableCameras();
export const sdkVersion = SmartSpectraSDK.version;

/** Shrink a frame to a small greyscale thumbnail. Kept in memory only. */
export function toPreview(buf, width, height, stride, format) {
  const bytes = { [PixelFormat.kRGB]: 3, [PixelFormat.kBGR]: 3, [PixelFormat.kRGBA]: 4, [PixelFormat.kBGRA]: 4 }[format];
  if (!bytes) return null;
  const out = Buffer.allocUnsafe(PREVIEW_W * PREVIEW_H);
  for (let y = 0; y < PREVIEW_H; y++) {
    const row = Math.floor((y * height) / PREVIEW_H) * stride;
    for (let x = 0; x < PREVIEW_W; x++) {
      const i = row + Math.floor((x * width) / PREVIEW_W) * bytes;
      out[y * PREVIEW_W + x] = (buf[i] + 2 * buf[i + 1] + buf[i + 2]) >> 2;
    }
  }
  return out;
}

export class Sensor {
  constructor({ buffer, getKey, getCamera, onFail }) {
    Object.assign(this, { buffer, getKey, getCamera, onFail });
    this.preview = null;
    this.sdk = null;
    this.teardown = Promise.resolve();
    this.wanted = false;
  }

  async start() {
    this.wanted = true;
    this.buffer.reset();
    // SDK state is process-global: finish closing the last session first.
    await this.teardown;
    if (!this.wanted || this.sdk) return;
    try {
      const sdk = new SmartSpectraSDK({
        apiKey: this.getKey(),
        enableTelemetry: false,
        requestedMetrics: [...breathingMetrics, ...cardioMetrics, MetricType.TALKING],
      });
      this.sdk = sdk;
      const live = (fn) => (...args) => { if (this.sdk === sdk) fn(...args); };
      sdk.on('metrics', live((bytes) => this.buffer.metrics(decodeMetrics(bytes))));
      sdk.on('validationStatus', live((code, _ts, hint) => this.buffer.validation(code, hint)));
      sdk.on('error', live((code, message) => this.fail(code, message)));
      let n = 0;
      sdk.on('videoOutput', live((buf, w, h, stride, format) => {
        if (n++ % 4 === 0) this.preview = toPreview(buf, w, h, stride, format);
      }));
      const id = this.getCamera();
      sdk.useCamera(id ? CameraSelection.byId(id) : CameraSelection.default, { width: 1280, height: 720, fps: 30 });
      sdk.start();
    } catch (err) {
      this.fail(err.code, err.message);
    }
  }

  fail(code, message) {
    this.stop();
    this.onFail(ERROR_TEXT[code] ?? message, code === SmartSpectraErrorCode.kAuthenticationFailed);
  }

  stop() {
    this.wanted = false;
    this.preview = null;
    const sdk = this.sdk;
    this.sdk = null;
    this.buffer.reset();
    if (!sdk) return this.teardown;
    this.teardown = (async () => {
      try { await sdk.stopAsync(); } catch { /* it may never have started */ }
      try { await sdk.destroy(); } catch (err) { console.error('SDK teardown:', err.message); }
    })();
    return this.teardown;
  }
}
