'use client' // 1. This tells Next.js this file has interactive buttons and state

import { useActionState, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  saveEpaSettingsAction,
  saveDefaultEmergencyPhoneAction,
  getDefaultEmergencyPhoneAction,
  getRcrainfoSignInUrlAction,
} from '@/app/actions/epaActions';
import {
  getExceptionRemindersEnabledAction,
  setExceptionRemindersEnabledAction,
} from '@/app/actions/exceptionReminderActions';
import { signOutAction, changePasswordAction } from '@/app/actions/authActions';
import {
  inviteDelegateAction,
  listMyDelegatesAction,
  revokeDelegateAction,
} from '@/app/actions/delegateActions';
import type { DelegateRecord, DelegateSiteType } from '@/services/delegateRepository';
import { getMyAccountTypeAction, setMyAccountTypeAction } from '@/app/actions/accountActions';
import { getMyAdminRoleAction } from '@/app/actions/adminActions';
import type { AccountType } from '@/services/profileRepository';
import {
  addManagedSiteAction,
  listMyManagedSitesAction,
  removeManagedSiteAction,
} from '@/app/actions/generatorSiteActions';
import type { ManagedSite } from '@/services/generatorSiteRepository';
import {
  inviteTeamMemberAction,
  listMyTeamAction,
  revokeTeamMemberAction,
  getMyTeamMembershipStatusAction,
} from '@/app/actions/teamActions';
import type { TeamMemberRecord } from '@/services/teamRepository';
import {
  requestCustomerConnectionAction,
  listMyCustomersAction,
  revokeCustomerConnectionAction,
  listConnectedThirdPartiesForSiteAction,
} from '@/app/actions/thirdPartyCustomerActions';
import type { ThirdPartyCustomer } from '@/services/thirdPartyCustomerRepository';
import { SiteSearchField } from '@/app/manifests/new/SiteSearchField';
import type { SiteSearchResultItem } from '@/lib/rcrainfo/types';
import { SYSTEM_DEFAULT_EMERGENCY_PHONE } from '@/lib/constants';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';

export default function EpaSettingsPage() {
  // 2. 'useActionState' connects our form to the Server Action.
  // [state] = the result (success/error)
  // [formAction] = the function we link to the form
  // [isPending] = true if the form is currently saving
  const [state, formAction, isPending] = useActionState(saveEpaSettingsAction, null);

  // RCRAInfo sign-in for the environment the app actually uses; null (no link) if RCRAINFO_ENV isn't configured.
  const [rcraSignInUrl, setRcraSignInUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getRcrainfoSignInUrlAction().then((url) => {
      if (!cancelled) setRcraSignInUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const [phoneState, savePhoneAction, isPhonePending] = useActionState(
    saveDefaultEmergencyPhoneAction,
    null
  );

  const [accountType, setAccountType] = useState<AccountType | null>(null);
  const refreshAccountType = () => getMyAccountTypeAction().then(setAccountType);
  useEffect(() => {
    refreshAccountType();
  }, []);

  const [adminRole, setAdminRole] = useState<string | null>(null);
  useEffect(() => {
    getMyAdminRoleAction().then(setAdminRole);
  }, []);

  const [teamMembership, setTeamMembership] = useState<{ ownerEmail: string } | null>(null);
  useEffect(() => {
    getMyTeamMembershipStatusAction().then(setTeamMembership);
  }, []);

  // Pre-fills with whatever the user has already saved -- unlike the API
  // credentials (write-only, never redisplayed since they're secrets),
  // the emergency phone isn't sensitive, so showing the current value
  // saves having to remember/retype it. Controlled (not defaultValue) so
  // it survives this form's own submissions like every other controlled
  // field in this app.
  const [defaultEmergencyPhone, setDefaultEmergencyPhone] = useState('');
  useEffect(() => {
    getDefaultEmergencyPhoneAction().then((phone) => {
      if (phone) setDefaultEmergencyPhone(phone);
    });
  }, []);

  return (
    <div className="mx-auto w-full max-w-xl px-6 py-10">
      <div className="mb-6 flex items-baseline justify-between">
        <h1 className="text-2xl font-bold text-brand-navy">Settings</h1>
        <form action={signOutAction}>
          <button type="submit" className="text-sm font-medium text-brand-blue hover:underline">
            Sign out
          </button>
        </form>
      </div>

      {teamMembership && (
        <div className="mb-6 rounded-md bg-amber-50 border border-amber-200 px-4 py-2 text-sm text-amber-800">
          You&apos;re a team member of <strong>{teamMembership.ownerEmail}</strong> — your generator
          sites, waste profiles, and dashboard above reflect their workspace, not a separate one of
          your own.
        </div>
      )}

      <div className="flex flex-col gap-6">
        {adminRole && accountType && (
          <Card className="p-6">
            <TestAccountTypeSection
              accountType={accountType}
              onChanged={(next) => {
                setAccountType(next);
                refreshAccountType();
              }}
            />
          </Card>
        )}

        <Card className="p-6">
          <h2 className="text-lg font-bold text-brand-navy">RCRAInfo API credentials</h2>
          <p className="mt-1 text-sm text-gray-600">Securely store your API credentials.</p>

          {/* 3. The 'action' prop tells the form to run our Server Action when submitted */}
          <form action={formAction} className="mt-4 flex flex-col gap-4">
            {/* Names/ids deliberately avoid "user", "email", "pass" and "login" so password managers
                don't treat this pair as a sign-in form (Chrome was filling the login email into the ID box). */}
            <Input
              id="rcra_api_identifier"
              name="rcra_api_identifier"
              type="text"
              label="EPA Site ID (API ID)"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              required
            />
            <div>
              <Input
                id="rcra_api_secret_value"
                name="rcra_api_secret_value"
                type="password"
                label="EPA Secret Key"
                autoComplete="new-password"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                required
              />
              <p className="mt-1 text-xs text-gray-500">
                Sign in as a Site Manager, go to Tools &gt; API, regenerate the key, and paste it here. The API ID
                stays the same, and the new key is only shown once.
                {rcraSignInUrl && (
                  <>
                    {' '}
                    <a
                      href={rcraSignInUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-brand-blue underline"
                    >
                      Regenerate key
                    </a>
                  </>
                )}
              </p>
            </div>

            {/* 4. We use 'isPending' to disable the button so the user doesn't click twice */}
            <Button type="submit" disabled={isPending} className="self-start">
              {isPending ? 'Saving Securely...' : 'Save Credentials'}
            </Button>

            {/* 5. Show a message to the user based on the 'state' returned by the Server Action */}
            {state?.success && <p className="text-sm text-green-700">✅ {state.message}</p>}
            {state?.error && <p className="text-sm text-red-600">❌ {state.error}</p>}
          </form>
        </Card>

        <Card className="p-6">
          <h2 className="text-lg font-bold text-brand-navy">Default emergency phone</h2>
          <p className="mt-1 text-sm text-gray-600">
            Pre-fills the emergency response phone field when creating a manifest — still
            editable per manifest. Independent of your API credentials above, so updating this
            never requires re-entering your API key.
          </p>

          <form action={savePhoneAction} className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Input
                id="defaultEmergencyPhone"
                name="defaultEmergencyPhone"
                type="text"
                label="Emergency phone number"
                placeholder={`${SYSTEM_DEFAULT_EMERGENCY_PHONE} (system default)`}
                value={defaultEmergencyPhone}
                onChange={(e) => setDefaultEmergencyPhone(e.target.value)}
                hint={`Leave blank to use the system default (${SYSTEM_DEFAULT_EMERGENCY_PHONE}).`}
              />
            </div>

            <Button type="submit" disabled={isPhonePending}>
              {isPhonePending ? 'Saving...' : 'Save phone number'}
            </Button>
          </form>
          {phoneState?.success && <p className="mt-2 text-sm text-green-700">✅ {phoneState.message}</p>}
          {phoneState?.error && <p className="mt-2 text-sm text-red-600">❌ {phoneState.error}</p>}
        </Card>

        {!teamMembership && (
          <Card className="p-6">
            <ExceptionRemindersSection />
          </Card>
        )}

        <Card className="p-6">
          <PasswordChangeSection />
        </Card>

        {(accountType === 'generator' || teamMembership) && (
          <Card className="p-6">
            <GeneratorSitesSection isTeamMember={!!teamMembership} />
          </Card>
        )}

        {accountType === 'third_party' && (
          <Card className="p-6">
            <ThirdPartyCustomersSection />
          </Card>
        )}

        {!teamMembership && (
          <Card className="p-6">
            <TeamSection />
          </Card>
        )}

        <Card className="p-6">
          <DelegatesSection />
        </Card>
      </div>

      <p className="mt-6 flex flex-col gap-1">
        <Link href="/manifests" className="text-brand-blue hover:underline">
          Look up a manifest →
        </Link>
        <Link href="/profiles" className="text-brand-blue hover:underline">
          Manage waste profiles →
        </Link>
      </p>
    </div>
  );
}

const SITE_TYPE_OPTIONS: { value: DelegateSiteType; label: string; warn?: boolean }[] = [
  {
    value: 'Generator',
    label: 'Generator — the "cradle to grave" signature; grant carefully',
    warn: true,
  },
  { value: 'Transporter', label: 'Transporter (e.g. a driver)' },
  { value: 'Tsdf', label: 'Designated facility' },
];

const ACCOUNT_TYPE_OPTIONS: { value: AccountType; label: string }[] = [
  { value: 'generator', label: 'Generator' },
  { value: 'transporter', label: 'Transporter' },
  { value: 'disposal', label: 'Disposal facility' },
  { value: 'third_party', label: 'Third party' },
];

/**
 * Admin-only testing tool -- switches the caller's own account_type so an
 * admin can see the app (nav, dashboard, creation locks) as any of the
 * four account types without a separate test signup. Gated here only for
 * UI purposes; the real authorization boundary is set_my_account_type()'s
 * own is_admin_caller() check. Router refresh picks up the new type in
 * the server-rendered nav (layout.tsx), which this page's own client
 * state can't reach on its own.
 */
function TestAccountTypeSection({
  accountType,
  onChanged,
}: {
  accountType: AccountType;
  onChanged: (next: AccountType) => void;
}) {
  const router = useRouter();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = async (next: AccountType) => {
    if (next === accountType) return;
    setIsPending(true);
    setError(null);
    const result = await setMyAccountTypeAction(next);
    setIsPending(false);
    if (result && !result.success) {
      setError(result.error);
      return;
    }
    onChanged(next);
    router.refresh();
  };

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">🧪 Testing: account type</h2>
      <p className="mt-1 text-sm text-gray-600">
        Admin-only. Switches <strong>your own account</strong> to see the app as a different
        account type -- useful for testing without a separate signup. Change it back to
        &quot;Generator&quot; when you&apos;re done to restore your normal view.
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {ACCOUNT_TYPE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            disabled={isPending || opt.value === accountType}
            onClick={() => handleChange(opt.value)}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 ${
              opt.value === accountType
                ? 'border-brand-blue bg-brand-tint text-brand-navy'
                : 'border-gray-300 bg-white text-gray-700 hover:border-brand-blue'
            }`}
          >
            {opt.value === accountType ? `✓ ${opt.label}` : opt.label}
          </button>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-red-600">❌ {error}</p>}
    </div>
  );
}

function PasswordChangeSection() {
  const [state, formAction, isPending] = useActionState(changePasswordAction, null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    if (state?.success) {
      setPassword('');
      setConfirmPassword('');
    }
  }, [state]);

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">Change password</h2>
      <p className="mt-1 text-sm text-gray-600">Update the password for this account.</p>

      <form action={formAction} className="mt-4 flex flex-col gap-4 max-w-sm">
        <Input
          id="new-password"
          name="password"
          type="password"
          label="New password"
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Input
          id="confirm-password"
          name="confirmPassword"
          type="password"
          label="Confirm new password"
          required
          minLength={6}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
        <Button type="submit" disabled={isPending} className="self-start">
          {isPending ? 'Updating...' : 'Update password'}
        </Button>
        {state?.success && <p className="text-sm text-green-700">✅ {state.message}</p>}
        {state?.success === false && <p className="text-sm text-red-600">❌ {state.error}</p>}
      </form>
    </div>
  );
}

/**
 * Generator sites this account manages -- locks down generator selection
 * everywhere else (waste profiles, label printing, manifest creation) to
 * just these, instead of the open EPA site search any account could
 * previously use for the generator slot. Self-attested (validated against
 * RCRAInfo as a real Generator site, but not "authorized" in any EPA
 * sense -- see generator_managed_sites' migration comment).
 */
function GeneratorSitesSection({ isTeamMember }: { isTeamMember: boolean }) {
  const [sites, setSites] = useState<ManagedSite[] | null>(null);
  const [addState, addFormAction, isAddPending] = useActionState(addManagedSiteAction, null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [connectedThirdParties, setConnectedThirdParties] = useState<string[]>([]);

  const refreshSites = () => {
    listMyManagedSitesAction().then((list) => {
      setSites(list);
      Promise.all(list.map((s) => listConnectedThirdPartiesForSiteAction(s.epaSiteId))).then((results) => {
        const emails = new Set<string>();
        results.flat().forEach((c) => c.thirdPartyEmail && emails.add(c.thirdPartyEmail));
        setConnectedThirdParties([...emails]);
      });
    });
  };

  useEffect(() => {
    refreshSites();
  }, []);

  useEffect(() => {
    if (addState?.success) refreshSites();
  }, [addState]);

  const handleRemove = async (id: string) => {
    if (!confirm('Remove this generator site? Anything using it as "the generator" will need a different one selected.')) return;
    setRemovingId(id);
    await removeManagedSiteAction(id);
    setRemovingId(null);
    refreshSites();
  };

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">My generator sites</h2>
      <p className="mt-1 text-sm text-gray-600">
        {isTeamMember
          ? "These are the sites your team owner manages — only they can add or remove one."
          : <>Add the EPA ID(s) for sites you manage. ManifestMate can&apos;t verify RCRAInfo permissions
              directly, so double-check you have the right ID — these are the only sites you&apos;ll be able
              to pick when creating a waste profile, printing a label, or creating a manifest.</>}
      </p>

      {!isTeamMember && (
        <>
          <form action={addFormAction} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Input id="epaSiteId" name="epaSiteId" type="text" label="EPA Site ID" required placeholder="e.g. VAD000123456" />
            </div>
            <Button type="submit" disabled={isAddPending} className="self-start px-4 py-2 text-sm">
              {isAddPending ? 'Adding...' : 'Add site'}
            </Button>
          </form>
          {addState?.success && <p className="mt-2 text-sm text-green-700">✅ {addState.message}</p>}
          {addState?.success === false && <p className="mt-2 text-sm text-red-600">❌ {addState.error}</p>}
        </>
      )}

      {sites && sites.length > 0 && (
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-gray-500">
              <th className="py-1 font-medium">Site</th>
              <th className="py-1 font-medium">EPA ID</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.id} className="border-t border-gray-100">
                <td className="py-1.5">
                  {s.siteName}
                  <div className="text-xs text-gray-500">{s.siteAddress}</div>
                </td>
                <td className="py-1.5">{s.epaSiteId}</td>
                <td className="py-1.5 text-right">
                  {!isTeamMember && (
                    <button
                      type="button"
                      onClick={() => handleRemove(s.id)}
                      disabled={removingId === s.id}
                      className="text-xs font-semibold text-red-600 disabled:opacity-50"
                    >
                      {removingId === s.id ? 'Removing...' : 'Remove'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {connectedThirdParties.length > 0 && !isTeamMember && (
        <div className="mt-4 rounded-md bg-brand-tint px-3 py-2 text-sm text-brand-navy">
          <p className="font-semibold">Third parties with creation access to your sites:</p>
          <p className="mt-1">{connectedThirdParties.join(', ')}</p>
          <p className="mt-1 text-xs text-gray-600">
            They can create records for you, but not sign as you. To let one of them sign too,
            invite their email as a Quick-Sign delegate below.
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Third-party (broker/consultant) customer list -- which generators this
 * account is allowed to act for. This is the one place a free EPA site
 * search stays (discovering a prospective client needs open search, there's
 * no existing list to restrict to yet). Submitting emails the site's POC an
 * approval link; the generator field on manifest/profile/label creation is
 * then restricted to whichever of these end up 'approved' (see
 * LockedGeneratorSelect's third_party source).
 */
function ThirdPartyCustomersSection() {
  const [customers, setCustomers] = useState<ThirdPartyCustomer[] | null>(null);
  const [requestState, requestFormAction, isRequestPending] = useActionState(requestCustomerConnectionAction, null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [siteEpaId, setSiteEpaId] = useState('');
  const [siteName, setSiteName] = useState('');
  const [siteAddress, setSiteAddress] = useState('');
  const [pocEmail, setPocEmail] = useState('');

  const fillFromSite = (site: SiteSearchResultItem) => {
    const addr = site.siteAddress;
    setSiteEpaId(site.epaSiteId);
    setSiteName(site.name);
    setSiteAddress([addr?.address1, addr?.city, addr?.state?.code, addr?.zip].filter(Boolean).join(', '));
    setPocEmail(site.contact?.email ?? '');
  };

  const refreshCustomers = () => {
    listMyCustomersAction().then(setCustomers);
  };

  useEffect(() => {
    refreshCustomers();
  }, []);

  useEffect(() => {
    if (requestState?.success) {
      refreshCustomers();
      setSiteEpaId('');
      setSiteName('');
      setSiteAddress('');
      setPocEmail('');
    }
  }, [requestState]);

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    await revokeCustomerConnectionAction(id);
    setRevokingId(null);
    refreshCustomers();
  };

  const statusLabel: Record<string, string> = {
    pending: 'Pending',
    approved: 'Approved',
    declined: 'Declined',
    revoked: 'Revoked',
  };

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">My customers</h2>
      <p className="mt-1 text-sm text-gray-600">
        Search for a generator you work with, and ManifestMate will email their point of contact an
        approval link. Once approved, you can create manifests, waste profiles, and labels for
        them — approving does <strong>not</strong> let you sign as them.
      </p>

      <form action={requestFormAction} className="mt-4 flex flex-col gap-3">
        <input type="hidden" name="epaSiteId" value={siteEpaId} />
        <input type="hidden" name="siteName" value={siteName} />
        <input type="hidden" name="siteAddress" value={siteAddress} />

        <div>
          <label className="mb-1 block text-sm font-medium text-brand-navy">Search registered generators</label>
          <SiteSearchField siteType="Generator" placeholder="Search by facility name…" onSelect={fillFromSite} />
        </div>

        {siteEpaId && (
          <div className="rounded-md bg-brand-tint px-3 py-2 text-sm text-brand-navy">
            <span className="font-semibold">{siteName}</span> ({siteEpaId})
          </div>
        )}

        <Input
          id="pocEmail"
          name="pocEmail"
          type="email"
          label="Point-of-contact email"
          required
          value={pocEmail}
          onChange={(e) => setPocEmail(e.target.value)}
          hint="Auto-filled from EPA's records when available — double-check it's the right person."
        />

        <Button type="submit" disabled={isRequestPending || !siteEpaId} className="self-start px-4 py-2 text-sm">
          {isRequestPending ? 'Sending...' : 'Send approval request'}
        </Button>
        {requestState?.success && <p className="text-sm text-green-700">✅ {requestState.message}</p>}
        {requestState?.success === false && <p className="text-sm text-red-600">❌ {requestState.error}</p>}
      </form>

      {customers && customers.length > 0 && (
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-gray-500">
              <th className="py-1 font-medium">Site</th>
              <th className="py-1 font-medium">Status</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {customers.map((c) => (
              <tr key={c.id} className="border-t border-gray-100">
                <td className="py-1.5">
                  {c.siteName}
                  <div className="text-xs text-gray-500">
                    {c.epaSiteId} · sent to {c.pocEmail}
                  </div>
                </td>
                <td className="py-1.5">{statusLabel[c.status] ?? c.status}</td>
                <td className="py-1.5 text-right">
                  {c.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(c.id)}
                      disabled={revokingId === c.id}
                      className="text-xs font-semibold text-red-600 disabled:opacity-50"
                    >
                      {revokingId === c.id ? 'Revoking...' : 'Revoke'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * Team / multi-seat accounts -- distinct from Quick-Sign delegation below:
 * a team member gets full shared-workspace access (your generator sites,
 * waste profiles, dashboard) and can create AND sign manifests using your
 * EPA credentials, not just sign. See team_members' migration comment for
 * why this is a separate, broader role. No transactional email is wired
 * up (same reasoning as Quick-Sign) -- you copy/send the invite link
 * yourself.
 */
function TeamSection() {
  const [team, setTeam] = useState<TeamMemberRecord[] | null>(null);
  const [inviteState, inviteFormAction, isInvitePending] = useActionState(inviteTeamMemberAction, null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const inviteLinkFor = (token: string) =>
    typeof window !== 'undefined' ? `${window.location.origin}/team/accept?token=${token}` : '';

  const handleCopy = (id: string, link: string) => {
    navigator.clipboard.writeText(link).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 2000);
    });
  };

  const refreshTeam = () => {
    listMyTeamAction().then(setTeam);
  };

  useEffect(() => {
    refreshTeam();
  }, []);

  useEffect(() => {
    if (inviteState?.success) refreshTeam();
  }, [inviteState]);

  const handleRemove = async (id: string) => {
    setRemovingId(id);
    await revokeTeamMemberAction(id);
    setRemovingId(null);
    refreshTeam();
  };

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">My team</h2>
      <p className="mt-1 text-sm text-gray-600">
        Invite a teammate (e.g. an employee helping run this site) to a full shared workspace —
        they&apos;ll see your generator sites and saved waste profiles, and can create and sign
        manifests using your EPA credentials, without needing their own RCRAInfo registration.
      </p>

      <form action={inviteFormAction} className="mt-4 flex flex-col gap-3">
        <Input id="teamInvitedEmail" name="invitedEmail" type="email" label="Email to invite" required />
        <Button type="submit" disabled={isInvitePending} className="self-start px-4 py-2 text-sm">
          {isInvitePending ? 'Creating invite...' : 'Create invite link'}
        </Button>
        {inviteState?.success && <p className="break-all text-sm text-green-700">✅ {inviteState.message}</p>}
        {inviteState?.success === false && <p className="text-sm text-red-600">❌ {inviteState.error}</p>}
      </form>

      {team && team.length > 0 && (
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-gray-500">
              <th className="py-1 font-medium">Email</th>
              <th className="py-1 font-medium">Status</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {team.map((m) => {
              const status = m.revoked_at ? 'Removed' : m.accepted_at ? 'Active' : 'Pending';
              const link = status === 'Pending' ? inviteLinkFor(m.invite_token) : null;
              return (
                <tr key={m.id} className="border-t border-gray-100">
                  <td className="py-1.5">
                    {m.invited_email}
                    {link && (
                      <div className="mt-1 flex items-center gap-2">
                        <code className="break-all rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                          {link}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy(m.id, link)}
                          className="whitespace-nowrap text-xs font-semibold text-brand-blue"
                        >
                          {copiedId === m.id ? 'Copied!' : 'Copy'}
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="py-1.5">{status}</td>
                  <td className="py-1.5 text-right">
                    {status === 'Active' && (
                      <button
                        type="button"
                        onClick={() => handleRemove(m.id)}
                        disabled={removingId === m.id}
                        className="text-xs font-semibold text-red-600 disabled:opacity-50"
                      >
                        {removingId === m.id ? 'Removing...' : 'Remove'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * Quick-Sign delegation ("sign on my behalf without their own EPA
 * credentials") -- see docs/delegate-quick-sign-design.md. No transactional
 * email is wired up in this project, so an invite produces a shareable link
 * the owner copies and sends themselves, rather than an automatic email.
 */
function DelegatesSection() {
  const [delegates, setDelegates] = useState<DelegateRecord[] | null>(null);
  const [inviteState, inviteFormAction, isInvitePending] = useActionState(
    inviteDelegateAction,
    null
  );
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeMessage, setRevokeMessage] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const inviteLinkFor = (token: string) =>
    typeof window !== 'undefined' ? `${window.location.origin}/delegate/accept?token=${token}` : '';

  const handleCopy = (id: string, link: string) => {
    navigator.clipboard.writeText(link).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 2000);
    });
  };

  const refreshDelegates = () => {
    listMyDelegatesAction().then(setDelegates);
  };

  useEffect(() => {
    refreshDelegates();
  }, []);

  // Re-fetch after a successful invite so the new pending row shows up
  // without the owner needing to reload the page.
  useEffect(() => {
    if (inviteState?.success) refreshDelegates();
  }, [inviteState]);

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    const result = await revokeDelegateAction(id);
    setRevokingId(null);
    setRevokeMessage(result?.success ? result.message : result?.error ?? null);
    refreshDelegates();
  };

  return (
    <div>
      <h2 className="text-lg font-bold text-brand-navy">Quick-Sign delegates</h2>
      <p className="mt-1 text-sm text-gray-600">
        Invite someone to sign manifests using your EPA credentials — useful for drivers or staff
        who shouldn&apos;t need their own RCRAInfo registration. EPA&apos;s own record will still
        show you as the signer; ManifestMate separately tracks who actually triggered each
        signature (see the FAQ).
      </p>

      <form action={inviteFormAction} className="mt-4 flex flex-col gap-3">
        <Input id="invitedEmail" name="invitedEmail" type="email" label="Email to invite" required />

        <div>
          <p className="mb-0.5 text-sm text-brand-navy">Allow signing as:</p>
          <p className="mb-1.5 text-xs text-gray-500">
            Leave all unchecked to allow any role your own credentials permit.
          </p>
          {SITE_TYPE_OPTIONS.map((opt) => (
            <label
              key={opt.value}
              className="mb-1 flex items-start gap-1.5 text-xs"
              style={{ color: opt.warn ? '#a15c00' : '#333' }}
            >
              <input type="checkbox" name="allowedSiteTypes" value={opt.value} className="mt-0.5" />
              {opt.label}
            </label>
          ))}
        </div>

        <Button type="submit" disabled={isInvitePending} className="self-start px-4 py-2 text-sm">
          {isInvitePending ? 'Creating invite...' : 'Create invite link'}
        </Button>

        {inviteState?.success && (
          <p className="break-all text-sm text-green-700">✅ {inviteState.message}</p>
        )}
        {inviteState?.success === false && <p className="text-sm text-red-600">❌ {inviteState.error}</p>}
      </form>

      {delegates && delegates.length > 0 && (
        <table className="mt-4 w-full border-collapse text-sm">
          <thead>
            <tr className="text-left text-gray-500">
              <th className="py-1 font-medium">Email</th>
              <th className="py-1 font-medium">Status</th>
              <th className="py-1 font-medium">Roles</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody>
            {delegates.map((d) => {
              const status = d.revoked_at ? 'Revoked' : d.accepted_at ? 'Active' : 'Pending';
              const link = status === 'Pending' ? inviteLinkFor(d.invite_token) : null;
              return (
                <tr key={d.id} className="border-t border-gray-100">
                  <td className="py-1.5">
                    {d.invited_email}
                    {link && (
                      <div className="mt-1 flex items-center gap-2">
                        <code className="break-all rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-500">
                          {link}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopy(d.id, link)}
                          className="whitespace-nowrap text-xs font-semibold text-brand-blue"
                        >
                          {copiedId === d.id ? 'Copied!' : 'Copy'}
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="py-1.5">{status}</td>
                  <td className="py-1.5">{d.allowed_site_types?.join(', ') || 'All'}</td>
                  <td className="py-1.5 text-right">
                    {!d.revoked_at && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(d.id)}
                        disabled={revokingId === d.id}
                        className="text-sm text-brand-blue disabled:cursor-not-allowed"
                      >
                        {revokingId === d.id ? 'Revoking…' : 'Revoke'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {revokeMessage && <p className="mt-1.5 text-sm text-gray-600">{revokeMessage}</p>}
    </div>
  );
}


/**
 * Opt in/out of the daily Exception Report reminder emails (sent when a
 * manifest passes day 45 and day 60 with no signed facility copy).
 */
function ExceptionRemindersSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getExceptionRemindersEnabledAction().then(setEnabled);
  }, []);

  const toggle = async (next: boolean) => {
    setSaving(true);
    setError('');
    const result = await setExceptionRemindersEnabledAction(next);
    if (result.success) setEnabled(next);
    else setError(result.error ?? 'Could not save that change.');
    setSaving(false);
  };

  return (
    <>
      <h2 className="text-lg font-bold text-brand-navy">Exception Report reminders</h2>
      <p className="mt-1 text-sm text-gray-600">
        Email me when a manifest has no signed facility copy after 45 days (find the copy) and after
        60 days (Exception Report due). At most one email per manifest per stage. The same warnings
        always appear on your dashboard.
      </p>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled ?? true}
          disabled={enabled === null || saving}
          onChange={(e) => toggle(e.target.checked)}
        />
        Send me Exception Report reminder emails
      </label>
      {error && <p className="mt-2 text-sm text-red-600">❌ {error}</p>}
    </>
  );
}
