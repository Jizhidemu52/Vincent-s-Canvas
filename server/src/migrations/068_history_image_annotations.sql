CREATE TABLE history_image_annotations (
    asset_id uuid PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    source_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    recognition_model text NOT NULL CHECK (char_length(recognition_model) BETWEEN 1 AND 160),
    label jsonb NOT NULL CHECK (jsonb_typeof(label)='object'),
    reviewed_at timestamptz NOT NULL DEFAULT now()
);
