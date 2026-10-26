'use strict';

const { money } = require('./projectFx');

/**
 * Bordro satırında işveren primi veya ayrıca prim alanı yoktur.
 * Dağıtılan parçalar yalnız kayıtlı normal ücret ve fazla mesai ücretidir.
 * Normal ücretin içinde, bordro anındaki gün düzeltmesi varsa o da vardır.
 * Projesiz saat paydanın içindedir, hiçbir projeye yazılmaz.
 * Payda sıfırsa tutar projelere bölünmez.
 */
function laborShare(component, projectHours, basisHours) {
  const basis = Number(basisHours);
  const hours = Number(projectHours);
  const amount = component == null ? 0 : Number(component);
  if (!Number.isFinite(amount)) return { share: null, reason: 'amount_missing' };
  if (!Number.isFinite(basis) || basis <= 0) return { share: money(0), reason: 'zero_basis' };
  if (!Number.isFinite(hours) || hours <= 0) return { share: money(0), reason: 'zero_project_hours' };
  return { share: money(amount * (hours / basis)), reason: null };
}

module.exports = { laborShare };
