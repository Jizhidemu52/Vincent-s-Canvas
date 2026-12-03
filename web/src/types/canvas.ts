export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Text = "text",
    Config = "config",
    Video = "video",
    Audio = "audio",
}

export type CanvasNodeStatus = "idle" | "success" | "loading" | "error";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";

export type CanvasCompareSource = {
    type: "image";
    content: string;
    storageKey?: string;
    label?: string;
};

export type CanvasStoredImageReference = {
    role?: string;
    originalFileName?: string;
    imageName?: string;
    imageVersion?: number;
    referenceKey: string;
    id: string;
    name: string;
    type: string;
    content: string;
    storageKey?: string;
    sourceNodeId?: string;
    origin: "upload" | "asset" | "canvas";
};

export type CanvasGenerationReference = CanvasStoredImageReference & { order: number };

/** A result's provenance. Editable drafts must never mutate this snapshot. */
export type CanvasGenerationRecord = {
    version: 1;
    id: string;
    sourceNodeId: string;
    configNodeId?: string;
    createdAt: string;
    prompt: string;
    inputPrompt: string;
    submittedPrompt?: string;
    references: CanvasGenerationReference[];
    parameters: {
        model: string;
        size: string;
        quality: string;
        imageOptions: string;
        systemPrompt: string;
        count: 1;
        generationType: CanvasImageGenerationType;
    };
    promptInput?: import("../../../shared/prompt-contracts").PromptInputData;
};

export type CanvasNodeMetadata = {
    tryoutTone?: Partial<Record<"brightness"|"contrast"|"saturate",number>>;
    tryout?: import("../../../shared/tryout").TryoutMeta;
    proposalBoard?: import("@/lib/canvas/proposal-board").AnyProposalBoard;
    imageConversation?: { conversationId: string; versionId: string; assetId: string; turnId: string | null };
    designTask?: { requestId: string; status: string; label: string };
    designExecutionId?: string;
    designProposal?: { title: string; features: string[]; rationale: string; references: Array<{ title: string; image: string }> };
    quickImageAction?: "remove-background" | "hd-upscale" | "vectorize" | "item-extract";
    locked?: boolean;
    imageAgent?: { parentNodeId?: string; workId: string; version: number; note: import("../../../shared/image-agent/work-note").ImageAgentWorkNote; spec?: import("../../../shared/image-agent-iteration").ImageAgentEditSpec };
    maskAdaptation?: import("@/lib/canvas/canvas-mask-adaptation").CanvasMaskAdaptation;
    promptInput?: import("../../../shared/prompt-contracts").PromptInputData;
    userInput?: import("../../../shared/prompt-contracts").PromptInputData;
    optimizingPrompt?: boolean;
    compiledPrompt?: string;
    submittedPrompt?: string;
    optimized?: boolean;
    reversePrompt?: { requestId: string; outputNodeId: string };
    promptTemplateSource?: {
        templateId: string; versionId: string; version: number; title: string;
        targetTool: import("@/services/api/prompts").PromptTargetTool;
        modelConfigId: string | null;
        modelSnapshot: import("@/services/api/prompts").PromptTemplate["modelSnapshot"];
        parameters: Record<string, unknown>; referenceAssetIds: string[];
        sourceTaskId: string | null; sourceAssetId: string | null;
        resolvedModel: import("@/services/api/prompts").PromptPricingResolution["selectedModel"];
        warnings: string[];
    };
    generationOrigin?: { configNodeId?: string; sourceNodeId: string; runId: string; mode: CanvasGenerationMode };
    generationRecord?: CanvasGenerationRecord;
    /** A display-only root; real task records remain on its children. */
    generationResultStack?: boolean;
    /** Stable input identity used only to group equivalent single-image runs. */
    generationStackSourceId?: string;
    imageTask?: import("@/lib/canvas/canvas-image-task-recovery").CanvasImageTaskBinding;
    mediaTask?: { requestId: string; taskId?: string; ownerId: string; projectId: string };
    generationSubmissionUncertain?: boolean;
    textRequestId?: string;
    designLibrarySource?: { entryId: string; imageId: string; title: string; authorName: string; assetId: string };
    sourceTaskId?: string;
    systemPrompt?: string;
    originalFileName?: string;
    imageName?: string;
    imageVersion?: number;
    content?: string;
    composerContent?: string;
    prompt?: string;
    draftPrompt?: string;
    /** undefined restores the record inputs; [] deliberately means no references. */
    draftImageReferences?: CanvasStoredImageReference[];
    status?: CanvasNodeStatus;
    errorDetails?: string;
    videoTaskId?: string;
    videoTaskCanRecover?: boolean;
    fontSize?: number;
    generationMode?: CanvasGenerationMode;
    configImageInputMode?: "per-image" | "combined";
    generationType?: CanvasImageGenerationType;
    model?: string;
    /** Image editor choice for the next run; never historical generation evidence. */
    draftModel?: string;
    size?: string;
    quality?: string;
    imageOptions?: string;
    count?: number;
    seconds?: string;
    videoMode?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    videoSeed?: string;
    videoAudioSetting?: string;
    videoNsfwCheck?: string;
    videoOutputFormat?: string;
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    references?: string[];
    compareSources?: CanvasCompareSource[];
    manualImageReferences?: CanvasStoredImageReference[];
    imageReferenceRoles?: Record<string, string>;
    excludedConnectedImageReferenceKeys?: string[];
    imageReferenceOrder?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    isBatchRoot?: boolean;
    batchRootId?: string;
    batchChildIds?: string[];
    batchUsesReferenceImages?: boolean;
    primaryImageId?: string;
    imageBatchExpanded?: boolean;
    storageKey?: string;
    mimeType?: string;
    serverAssetId?: string;
    bytes?: number;
    durationMs?: number;
    fps?: number;
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeType;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    kind?: "config-target" | "generation-output" | "config-sequence" | "sequence-input";
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeType;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    serverAssetId?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    imageName?: string;
    imageVersion?: number;
    mimeType?: string;
    id: string;
    dataUrl: string;
    storageKey?: string;
    prompt: string;
};

export type CanvasAgentMediaIntent = "image" | "video" | "image_to_video";
export type CanvasAgentMediaWorkflowCandidateStatus = "pending" | "success" | "failed";
export type CanvasAgentMediaWorkflowStageStatus = "idle" | "running" | "success" | "failed";

export type CanvasAgentMediaWorkflowCandidate = {
    nodeId: string;
    status: CanvasAgentMediaWorkflowCandidateStatus;
    url?: string;
    storageKey?: string;
};

export type CanvasAgentMediaWorkflowVideoResult = {
    nodeId: string;
    url: string;
    storageKey?: string;
};

export type CanvasAgentMediaWorkflow = {
    id: string;
    intent: CanvasAgentMediaIntent;
    prompt: string;
    imageModel: string;
    videoModel: string;
    imageCount: number;
    imageQuality?: string;
    imageOptions?: string;
    videoSeconds: string;
    aspectRatio: string;
    referenceNodeIds: string[];
    candidates: CanvasAgentMediaWorkflowCandidate[];
    selectedCandidateNodeId?: string;
    imageStatus: CanvasAgentMediaWorkflowStageStatus;
    videoStatus: CanvasAgentMediaWorkflowStageStatus;
    videoResult?: CanvasAgentMediaWorkflowVideoResult;
    error?: string;
};

export type CanvasAssistantMessageDetail = {
    mediaWorkflow?: CanvasAgentMediaWorkflow;
    [key: string]: unknown;
};

/** A style collection references ordinary nodes; folding never removes media. */
export type CanvasNodeGroup = {
    id: string;
    title: string;
    nodeIds: string[];
    collapsed: boolean;
    imageSequence?: {
        sourceNodeId: string;
        status: "idle" | "running" | "success" | "failed" | "stopped";
        error?: string;
        definitionKey?: string;
        steps: {
            configNodeId: string;
            inputConfigId?: string;
            status: "idle" | "running" | "success" | "failed" | "stale";
            definitionKey?: string;
            outputNodeId?: string;
            previousOutputIds?: string[];
        }[];
    };
};

export type CanvasAssistantAttachment = {
    id: string;
    name: string;
    url: string;
    storageKey?: string;
    serverAssetId?: string;
    width?: number;
    height?: number;
    mediaType: "image" | "video";
    imageReview?: {
        report: import("../../../shared/image-agent-iteration").ImageAgentReview;
        reviewedAt: string;
        fingerprint: string;
        inputs?: { revision: string; sources: Array<{ id: string; storageKey?: string; url: string }> };
    };
};

export type CanvasAssistantMessage = {
    id: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: CanvasAssistantMessageDetail;
    references?: CanvasAssistantReference[];
    contextReferences?: CanvasAssistantReference[];
    attachments?: CanvasAssistantAttachment[];
};

export type CanvasAssistantSession = {
    id: string;
    serverConversationId?: string;
    title: string;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
    focusImageId?: string;
    focusLocked?: boolean;
    newCreation?: boolean;
    focusRevision?: number;
    imageAgentRegion?: import("@/lib/image-agent/mask").ImageAgentRegionSelection;
    documents?: import("../../../shared/image-agent-documents").AgentDocument[];
    requirementCard?: import("../../../shared/image-agent-documents").DesignRequirementCard;
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startClientX?: number;
    startClientY?: number;
    fullyContained?: boolean;
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | { type: "canvas"; x: number; y: number; canvasPosition: Position }
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      };
