import { redirect } from 'next/navigation';

/**
 * `/account-settings` is now `/account`.
 *
 * Account and settings were two pages describing one thing: the same person, the
 * same sign-in, the same preferences. Splitting them meant a user who wanted to
 * change their voice had to work out which of two similarly named pages owned
 * that switch, and it meant two places to keep in step.
 *
 * Everything now lives on `/account` in tabs — Profile, Settings, Features,
 * Security, Memory — with memory and the privacy controls alongside the rest.
 *
 * This is a permanent (308) redirect rather than a 404, because the old URL has
 * been linked from the privacy policy, the settings dialog and user management.
 * A dead link on a privacy policy is a broken promise about how to reach the
 * operator, so the old address keeps working.
 */
export default function AccountSettingsPage() {
  redirect('/account');
}
