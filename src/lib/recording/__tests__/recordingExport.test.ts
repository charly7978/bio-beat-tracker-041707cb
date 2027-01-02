import { describe, it, expect } from 'vitest';
import { recordingFileName } from '../recordingUpload';

describe('archivos de medición para exportar', () => {
  it('el nombre lleva la fecha de la medición y dice si está comprimido', () => {
    expect(recordingFileName('20270102033000-ab12cd34', 'gzip')).toBe('biobeat-20270102033000-ab12cd34.bbr.gz');
    expect(recordingFileName('20270102033000-ab12cd34', 'identity')).toBe('biobeat-20270102033000-ab12cd34.bbr');
  });
});
