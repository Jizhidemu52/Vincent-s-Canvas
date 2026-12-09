import { PenTool, BookMarked, Box, FileText, Grid2x2, ImagePlus, Images, Layers3, Lightbulb, MessageSquare, Palette, RotateCcw, ScanLine, Scissors, ShieldCheck, UserRoundCog, Video } from "lucide-react";

import type { AdminOperationType } from "@/lib/admin-domain";
import { LAYER_STUDIO_LABEL } from "../../../shared/layer-studio";

export const navigationTools = [
    { slug: "local-restyle", path: "/local-restyle", label: "局部改款", icon: Scissors, group: "local" },
    { slug: "garment-colorway", path: "/garment-colorway", label: "服装配色", icon: Palette, group: "local" },
    { slug: "back-design", path: "/back-design", label: "背面设计", icon: RotateCcw, group: "local" },
    { slug: "layer-studio", path: "/layer-studio", label: LAYER_STUDIO_LABEL, icon: Layers3, group: "local" },
    { slug: "remove-background", path: "/remove-background", label: "一键去背景", icon: Scissors, group: "local" },
    { slug: "vectorize", path: "/vectorize", label: "图片转矢量图", icon: PenTool, group: "local" },
    { slug: "hd-upscale", path: "/hd-upscale", label: "高清放大", icon: ScanLine, group: "local" },
    { slug: "item-extract", path: "/item-extract", label: "提取产品图", icon: Box, group: "local" },
    {
        slug: "creative",
        path: "/creative",
        label: "创意设计",
        icon: Lightbulb,
        group: "local",
    },
    {
        slug: "image-edit",
        path: "/image?tool=image-edit",
        label: "图片编辑",
        icon: ImagePlus,
        group: "local",
    },
    {
        slug: "seamless-stitch",
        path: "/image?tool=seamless-stitch",
        label: "无缝拼接",
        icon: Grid2x2,
        group: "local",
    },
    {
        slug: "midjourney-blend",
        path: "/image?tool=midjourney-blend",
        label: "MJ 多图融合",
        icon: Images,
        group: "local",
    },
    {
        slug: "video",
        path: "/video",
        label: "视频生成",
        icon: Video,
        group: "local",
    },
    {
        slug: "prompts",
        path: "/prompts",
        label: "提示词库",
        icon: FileText,
        group: "local",
    },
    {
        slug: "my-prompts",
        path: "/my-prompts",
        label: "我的提示词",
        icon: BookMarked,
        group: "local",
    },
    {
        slug: "assets",
        path: "/assets",
        label: "素材库",
        icon: Images,
        group: "local",
    },
    {
        slug: "gpt-chat",
        path: "/chat",
        label: "对话改图",
        icon: MessageSquare,
        group: "online",
    },
    {
        slug: "canvas",
        path: "/canvas",
        label: "自由画布",
        icon: Box,
        group: "online",
    },
    {
        slug: "design-library",
        path: "/design-library",
        label: "设计灵感库",
        icon: BookMarked,
        group: "online",
    },
    {
        slug: "team",
        path: "/team",
        label: "我的小组",
        icon: UserRoundCog,
        group: "admin",
    },
    {
        slug: "admin",
        path: "/admin",
        label: "后台管理",
        icon: ShieldCheck,
        group: "admin",
    },
] as const;

export type NavigationGroup = (typeof navigationTools)[number]["group"];
export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];

export function navigationModuleKey(slug: NavigationToolSlug) {
    if (slug === "local-restyle" || slug === "garment-colorway" || slug === "back-design") return `creative-${slug}` as const;
    return slug === "remove-background" || slug === "vectorize" || slug === "item-extract" ? "image-edit" : slug === "hd-upscale" ? "detail-enhance" : slug === "my-prompts" ? "prompts" : slug;
}

export const navigationToolBilling: Partial<Record<NavigationToolSlug, { operationType: AdminOperationType | "chat"; toolKey: string }>> = {
    "remove-background": { operationType: "inpaint", toolKey: "image-edit" },
    "vectorize": { operationType: "inpaint", toolKey: "image-edit" },
    "hd-upscale": { operationType: "upscale", toolKey: "detail-enhance" },
    "item-extract": { operationType: "inpaint", toolKey: "image-edit" },
    "gpt-chat": { operationType: "chat", toolKey: "gpt-chat" },
    "image-edit": { operationType: "inpaint", toolKey: "image-edit" },
    "seamless-stitch": { operationType: "seamless_stitch", toolKey: "seamless-stitch" },
    "midjourney-blend": { operationType: "image_generation", toolKey: "midjourney-blend" },
    video: { operationType: "video_generation", toolKey: "video" },
};
