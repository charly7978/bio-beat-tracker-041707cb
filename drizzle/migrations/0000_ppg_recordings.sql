CREATE TABLE public.ppg_recordings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  storage_path text NOT NULL UNIQUE,
  format_version integer NOT NULL DEFAULT 1,
  encoding text NOT NULL DEFAULT 'gzip',
  started_at timestamptz NOT NULL,
  duration_ms integer NOT NULL DEFAULT 0,
  sample_count integer NOT NULL DEFAULT 0,
  sample_rate_hz numeric NOT NULL DEFAULT 0,
  byte_size integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  app_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ppg_recordings_user_started_idx ON public.ppg_recordings (user_id, started_at DESC);
GRANT SELECT, INSERT, DELETE ON public.ppg_recordings TO authenticated;
GRANT ALL ON public.ppg_recordings TO service_role;
ALTER TABLE public.ppg_recordings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own recordings" ON public.ppg_recordings FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own recordings" ON public.ppg_recordings FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own recordings" ON public.ppg_recordings FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "Users can read own ppg recordings" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'ppg-recordings' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "Users can upload own ppg recordings" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'ppg-recordings' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "Users can delete own ppg recordings" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'ppg-recordings' AND (storage.foldername(name))[1] = auth.uid()::text);