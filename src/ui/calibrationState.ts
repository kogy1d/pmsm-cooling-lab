export interface CalibrationDraft {
  measuredWinding: string;
  measuredYoke: string;
  message?: string;
}

export const DEFAULT_CALIBRATION_DRAFT: Readonly<CalibrationDraft> =
  Object.freeze({
    measuredWinding: "111.87",
    measuredYoke: "55.62",
  });

export function calibrationDraftForReset(
  previousResetToken: number,
  resetToken: number,
  current: CalibrationDraft,
): CalibrationDraft {
  return previousResetToken === resetToken
    ? current
    : { ...DEFAULT_CALIBRATION_DRAFT };
}
