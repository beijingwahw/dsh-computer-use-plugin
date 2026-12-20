/** PhysicalErrorKind 运行时值（声明合并：const + type 同名，TS 支持） */
export const PhysicalErrorKind = {
    INVALID_ARGS: 'invalid_args',
    // 融合（ΠΑΝ-128 × 执-3）：镜像 Python ErrorKind.INVALID_STATE（资源状态越界）
    INVALID_STATE: 'invalid_state',
    OUT_OF_BOUNDS: 'out_of_bounds',
    UNKNOWN_BUTTON: 'unknown_button',
    UNKNOWN_KEY: 'unknown_key',
    ELEMENT_NOT_FOUND: 'element_not_found',
    SCREEN_CAPTURE_FAILED: 'screen_capture_failed',
    OCR_UNAVAILABLE: 'ocr_unavailable',
    VLM_UNAVAILABLE: 'vlm_unavailable',
    ACTION_TIMEOUT: 'action_timeout',
    WINDOW_UNAVAILABLE: 'window_unavailable',
    UNAUTHORIZED: 'unauthorized',
    INTERNAL_ERROR: 'internal_error',
    // ΠΑΝ-128: 与 Python 端 errors.py ErrorKind 闭集对齐（additive —— 旧 kind 语义不变）
    DEVICE_UNREACHABLE: 'device_unreachable',
    BUSY: 'busy',
    TRANSPORT_ERROR: 'transport_error',
    CLIENT_TIMEOUT: 'client_timeout',
};
export const ALL_CAPS = [
    'click', 'type', 'scroll', 'hotkey', 'drag',
    'screenshot', 'ui_tree', 'switch_window', 'shm_delete',
    'action', 'input_hold',
    // ΠΑΝ-128: 与 Python auth.ALL_CAPS 闭集同源镜像（程序化对账：test/pan128.capContract.test.ts）
    'admin', 'observe',
];
export const OCR_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const OCR_IMAGE_MAX_PIXELS = 32000000;
export const OCR_IMAGE_MAX_SIDE = 8192;
/** D-G59：规范原生窗口身份（Windows HWND、X11 window id 或 macOS window id）。 */
export function isCanonicalNativeWindowId(value) {
    if (typeof value !== 'string')
        return false;
    const match = /^(win32|x11|macos):([1-9][0-9]{0,9})$/.exec(value);
    return match !== null && Number.parseInt(match[2], 10) <= 0xFFFFFFFF;
}
