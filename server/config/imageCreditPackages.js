/**
 * Authoritative One-Time Image Credit Add-On Package Configuration
 * Backend single source of truth for package names, credit quantities, and integer paise prices.
 * Never trust frontend-supplied prices, currencies, or credit counts.
 */

export const IMAGE_CREDIT_PACKAGES = Object.freeze({
  img_pack_small: Object.freeze({
    packageId: 'img_pack_small',
    name: 'Small',
    credits: 10,
    amountInPaise: 14900,
    currency: 'INR',
    active: true
  }),
  img_pack_medium: Object.freeze({
    packageId: 'img_pack_medium',
    name: 'Medium',
    credits: 30,
    amountInPaise: 39900,
    currency: 'INR',
    active: true
  }),
  img_pack_large: Object.freeze({
    packageId: 'img_pack_large',
    name: 'Large',
    credits: 75,
    amountInPaise: 89900,
    currency: 'INR',
    active: true
  }),
  img_pack_agency: Object.freeze({
    packageId: 'img_pack_agency',
    name: 'Agency',
    credits: 200,
    amountInPaise: 199900,
    currency: 'INR',
    active: true
  })
});

function serializePackage(pkg) {
  if (!pkg) return null;
  const amountInr = Number((pkg.amountInPaise / 100).toFixed(2));
  const costPerCreditInr = Number((amountInr / pkg.credits).toFixed(2));
  return {
    packageId: pkg.packageId,
    name: pkg.name,
    credits: pkg.credits,
    amountInPaise: pkg.amountInPaise,
    amountInr,
    currency: pkg.currency,
    costPerCreditInr,
    active: pkg.active
  };
}

export function listActiveImageCreditPackages() {
  return Object.values(IMAGE_CREDIT_PACKAGES)
    .filter((pkg) => pkg.active === true)
    .map(serializePackage);
}

export function getImageCreditPackage(packageId) {
  if (typeof packageId !== 'string') return null;
  const cleanId = packageId.trim();
  if (!cleanId || !Object.prototype.hasOwnProperty.call(IMAGE_CREDIT_PACKAGES, cleanId)) {
    return null;
  }
  const pkg = IMAGE_CREDIT_PACKAGES[cleanId];
  return pkg?.active ? serializePackage(pkg) : null;
}

export default IMAGE_CREDIT_PACKAGES;
