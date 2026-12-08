import { Modal } from "antd";
import { referenceSizeMessage } from "../../../shared/image-reference-limit";

export async function compressReferenceCopy(file: File, index: number, limit: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const message = referenceSizeMessage(index, file.size, limit);
    if (!file.size || !["image/jpeg", "image/png", "image/webp"].includes(file.type))
        throw new Error(message + "请重新选择静态 PNG、JPEG 或 WebP 图片。");
    await new Promise<void>((resolve, reject) => {
        const stop = () => {
            modal.destroy();
            reject(new DOMException("已取消参考图压缩，尚未提交生成。", "AbortError"));
        };
        const modal = Modal.confirm({
            title: message,
            content: "仅为本次生成制作静态副本，保留原图、尺寸和透明区域。",
            okText: "压缩副本后继续",
            cancelText: "取消",
            autoFocusButton: "cancel",
            onOk: () => resolve(),
            onCancel: () => reject(new DOMException("已取消参考图压缩，尚未提交生成。", "AbortError")),
            afterClose: () => signal?.removeEventListener("abort", stop),
        });
        signal?.addEventListener("abort", stop, { once: true });
    });
    signal?.throwIfAborted();
    const url = URL.createObjectURL(file);
    const image = new Image();
    const canvas = document.createElement("canvas");
    try {
        image.src = url;
        await image.decode();
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("当前设备无法制作图片副本，请选择较小的参考图。");
        context.drawImage(image, 0, 0);
        for (const quality of [0.92, 0.8, 0.65, 0.45]) {
            signal?.throwIfAborted();
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
            if (blob && blob.size > 0 && blob.size <= limit && ["image/png", "image/webp"].includes(blob.type)) {
                const suffix = blob.type === "image/png" ? "png" : "webp";
                return new File([blob], file.name.replace(/\.[^.]+$/, "") + "-参考副本." + suffix, { type: blob.type });
            }
        }
        throw new Error("保持原尺寸后副本仍超过大小限制，请选择较小的参考图。");
    } finally {
        canvas.width = canvas.height = 0;
        URL.revokeObjectURL(url);
    }
}
