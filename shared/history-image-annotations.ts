import { z } from "zod";

export const reviewedImageAnnotationSchema = z.strictObject({
  category: z.string().trim().min(1).max(30),
  description: z.string().trim().min(1).max(120),
  differences: z.array(z.strictObject({
    part: z.string().trim().min(1).max(30),
    before: z.string().trim().min(1).max(60),
    after: z.string().trim().min(1).max(60),
  })).max(6),
});

export type HistoryImageAnnotations = {
  request: {
    category: string | null;
    changes: Array<{ part: string; before: string | null; after: string | null; text: string }>;
  };
  images: Array<{
    position: number;
    reviewed?: boolean;
    category: string | null;
    description: string | null;
    differences: Array<{ part: string; before: string; after: string }>;
  }>;
};
