import type { InsulationLedger } from "../thermal/insulationLedger";

export function InsulationLedgerCard({
  ledger,
  locked = false,
  compact = false,
}: {
  ledger: InsulationLedger;
  locked?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={`insulation-ledger${compact ? " compact" : ""}`}>
      <div className="ledger-title">
        <strong>绝缘升级双账本</strong>
        {locked && <span>已锁定 F 级 155 ℃</span>}
      </div>
      <div className="ledger-grid">
        <div>
          <span>① 纯导热改善</span>
          <strong>
            {ledger.baselineHotspotC.toFixed(1)} →{" "}
            {ledger.selectedHotspotC.toFixed(1)} ℃
          </strong>
          <small>净降温 −{ledger.conductionDropK.toFixed(1)} K</small>
        </div>
        <div>
          <span>② 绝缘等级变更</span>
          <strong>
            {ledger.baselineLimitC.toFixed(0)} →{" "}
            {ledger.selectedLimitC.toFixed(0)} ℃
          </strong>
          <small>红线上移 +{ledger.limitIncreaseK.toFixed(1)} K</small>
        </div>
      </div>
      <p>
        按原 F 级 155 ℃ 考核仍有余量{" "}
        <b>
          {ledger.fClassMarginK >= 0 ? "+" : ""}
          {ledger.fClassMarginK.toFixed(1)} K
        </b>
        ，合计安全余量增益 <b>+{ledger.totalMarginGainK.toFixed(1)} K</b>。
      </p>
    </div>
  );
}
