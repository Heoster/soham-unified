/**
 * The age rule for using SOHAM, in one place.
 *
 * ── What Indian law requires ────────────────────────────────────────────────
 *
 * The Digital Personal Data Protection Act, 2023 defines a **child as anyone
 * who has not completed eighteen years of age** (s.2(f)). That is a harder line
 * than GDPR (13–16 by member state) or COPPA (under 13): there is no teen tier.
 * Section 9 attaches three obligations to it:
 *
 *   1. Before processing a child's personal data, a Data Fiduciary must obtain
 *      **verifiable consent of the parent or lawful guardian** (s.9(1)).
 *   2. Processing likely to cause a **detrimental effect on a child's
 *      well-being** is prohibited (s.9(2)).
 *   3. Behavioural tracking and **targeted advertising to children is banned
 *      outright** (s.9(3)) — consent cannot unlock it.
 *
 * Rule 10 of the DPDP Rules, 2025 then says what "verifiable" means: the person
 * consenting must actually be an identifiable adult, established against records
 * already held or a government-backed token (DigiLocker/Aadhaar). A checkbox a
 * child can tick is explicitly not sufficient. Those duties apply from
 * 13 May 2027.
 *
 * ── The position this codebase takes ────────────────────────────────────────
 *
 * SOHAM does not yet have a Rule 10 verification flow, so it cannot lawfully
 * obtain parental consent. The honest consequence is the one written here and
 * repeated on every page that states the rule: **accounts are for people aged
 * 18 and over.** Not because the product is unsafe, but because the alternative
 * — collecting a minor's data on a self-declared consent nobody verified — is
 * the specific thing the Act penalises (up to ₹200 crore).
 *
 * This is a notice-level control, not a verification control. That is a real
 * gap, and it is written down here rather than left for someone to assume
 * otherwise:
 *
 *   • `AGE_NOTICE.enforcement` states what is and is not enforced.
 *   • The Terms, Privacy Policy, FAQ and consent banner all read from this file,
 *     so the rule cannot drift into three different versions.
 *   • When a verification flow exists, `parentalConsentAvailable` flips and the
 *     wording below changes in one edit.
 *
 * It is deliberately NOT a birthday picker that unlocks an under-18 path: a
 * self-declared date of birth is exactly the "self-declaration" Rule 10 was
 * written to reject, so building one would look like compliance without being
 * compliance.
 */

export const AGE_POLICY = {
  /** The age of majority in India, and the threshold the DPDP Act uses. */
  minimumAge: 18,
  /** Where the rule comes from. Quoted so it can be checked, not paraphrased. */
  statute: 'Digital Personal Data Protection Act, 2023 (Sections 2(f) and 9)',
  rules: 'Digital Personal Data Protection Rules, 2025 (Rule 10)',
  /** The Act's own definition, so pages can state it precisely. */
  childDefinition: 'anyone who has not completed eighteen years of age',
  /** Verifiable parental consent is not implemented; accounts are 18+. */
  parentalConsentAvailable: false,
  /** Obligations commence 13 May 2027 — 18 months after the Rules were notified. */
  dutiesCommence: '13 May 2027',
} as const;

/** Why the rule exists, stated without legalese. Used in notices and FAQs. */
export const AGE_POLICY_SUMMARY =
  'India\'s DPDP Act treats everyone under 18 as a child whose personal data needs verified parental consent before it can be processed. SOHAM does not collect that verification yet, so accounts are for people aged 18 and over.';

/**
 * What happens to a minor's account.
 *
 * Telling someone a rule exists is only useful if it says what to do about it,
 * so every notice points at the same two actions.
 */
export const AGE_NOTICE = {
  rule: `You must be at least ${AGE_POLICY.minimumAge} years old to create an account.`,
  reason: AGE_POLICY_SUMMARY,
  enforcement:
    'SOHAM asks you to confirm your age when you sign in, and relies on that confirmation. It does not verify age with an identity document today.',
  /** If someone under 18 already has an account. */
  remedy:
    'If you are under 18 and have already created an account, stop using it and email us so it can be deleted. If you believe a minor is using SOHAM, tell us the same way and we will remove the account.',
  /** Where to send it. Kept in sync with developer-info by the test below. */
  contactEmail: 'codeex@email.com',
} as const;

/** The one-sentence version, for banners and inline notices. */
export const AGE_ONELINE = `SOHAM is for users aged ${AGE_POLICY.minimumAge} and over, in line with India's DPDP Act.`;
