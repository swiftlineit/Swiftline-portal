"use client";

import PageLoadingRegion from "@/components/PageLoadingRegion";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FiAlertTriangle, FiInfo, FiLoader } from "react-icons/fi";
import { toast } from "react-toastify";
import { ClientDashboardLoading } from "@/components/client/ClientDashboardShell";
import CountryFlag from "@/components/CountryFlag";
import CountryAutocomplete from "@/components/ui/CountryAutocomplete";
import InfoTooltip from "@/components/ui/InfoTooltip";
import PackageEditor, {
  createPackageInput,
  type PackageInput
} from "@/components/rate-calculator/PackageEditor";
import ServiceResultCard from "@/components/rate-calculator/ServiceResultCard";
import {
  createRateCalculatorDraft,
  estimateRateCalculator,
  getRateCalculatorContext,
  type RateCalculatorAccount,
  type RateCalculatorEstimate,
  type RateCalculatorServiceType
} from "@/lib/rateCalculator";
import { buildRateCalculatorRequest } from "@/lib/rateCalculatorForm";
import { getVolumetricFormula } from "@/lib/shipmentPricing";
import { useClientUser } from "@/lib/useClientUser";

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

const originCountryCode = "IN";
const storageKey = "swiftline.rateCalculator.v1";

type SavedPackage = {
  weightKg: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
};

type SavedState = {
  selectedAccountId?: string;
  originPostcode?: string;
  destinationCountry?: string;
  destinationPostcode?: string;
  packages?: SavedPackage[];
  estimate?: RateCalculatorEstimate | null;
};

/**
 * The calculator survives a refresh.
 *
 * A quote is something a customer works on, not a single screen: they weigh a
 * box, look up the country, then come back to it. Keeping the last inputs and
 * quote in local storage means a reload- or a trip to another tab- returns them
 * to the same place. Edits still clear the quote so a stale total is never
 * mistaken for the current one.
 */
function savedStateKey(email?: string) {
  return email ? `${storageKey}:${email.toLowerCase()}` : storageKey;
}

function readSavedState(key: string): SavedState | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedState;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeSavedState(key: string, state: SavedState) {
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Storage can be unavailable (private mode, quota); the page still works.
  }
}

/**
 * A pre-booking calculator for multi-box international shipments.
 *
 * The customer enters the lane and the boxes once, then sees Courier and Cargo
 * priced side by side with transit, chargeable weights and a full charge
 * breakdown. Choosing a service opens a real draft with those inputs already
 * filled in, so the price shown here is the price booking starts from.
 */
export default function RateCalculatorPage() {
  const router = useRouter();
  const { user, loading: userLoading } = useClientUser();

  const [accounts, setAccounts] = useState<RateCalculatorAccount[]>([]);
  const [contextError, setContextError] = useState("");
  const [contextLoading, setContextLoading] = useState(true);
  const [selectedAccountId, setSelectedAccountId] = useState("");

  const [originPostcode, setOriginPostcode] = useState("");
  const [destinationCountry, setDestinationCountry] = useState("");
  const [destinationPostcode, setDestinationPostcode] = useState("");
  const [packages, setPackages] = useState<PackageInput[]>(() => [createPackageInput()]);

  const [estimate, setEstimate] = useState<RateCalculatorEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [formError, setFormError] = useState("");
  const [creatingService, setCreatingService] = useState<RateCalculatorServiceType | null>(null);

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.businessAccountId === selectedAccountId) ?? null,
    [accounts, selectedAccountId]
  );
  const hydratedRef = useRef(false);

  useEffect(() => {
    if (userLoading || !user) return;
    let active = true;
    const saved = readSavedState(savedStateKey(user.email));

    void getRateCalculatorContext()
      .then((result) => {
        if (!active) return;
        setAccounts(result.accounts);

        const savedAccount = saved?.selectedAccountId
          ? result.accounts.find((account) => account.businessAccountId === saved.selectedAccountId)
          : undefined;
        const preferred =
          savedAccount ?? result.accounts.find((account) => account.rateCardReady) ?? result.accounts[0];
        setSelectedAccountId(preferred?.businessAccountId ?? "");

        if (saved) {
          if (typeof saved.originPostcode === "string") setOriginPostcode(saved.originPostcode);
          if (typeof saved.destinationCountry === "string") setDestinationCountry(saved.destinationCountry);
          if (typeof saved.destinationPostcode === "string") setDestinationPostcode(saved.destinationPostcode);
          if (Array.isArray(saved.packages) && saved.packages.length) {
            setPackages(
              saved.packages.map((parcel) => ({
                ...createPackageInput(),
                weightKg: String(parcel?.weightKg ?? ""),
                lengthCm: String(parcel?.lengthCm ?? ""),
                widthCm: String(parcel?.widthCm ?? ""),
                heightCm: String(parcel?.heightCm ?? "")
              }))
            );
          }
          // Only restore the price when it belongs to the account still on
          // screen; switching accounts must never show the old account's money.
          if (
            saved.estimate &&
            preferred &&
            saved.selectedAccountId === preferred.businessAccountId
          ) {
            setEstimate(saved.estimate);
          }
        }

        hydratedRef.current = true;
      })
      .catch((error) => {
        if (active) setContextError(errorMessage(error, "The rate calculator could not be loaded."));
      })
      .finally(() => {
        if (active) setContextLoading(false);
      });

    return () => {
      active = false;
    };
  }, [user, userLoading]);

  useEffect(() => {
    if (!hydratedRef.current || !user?.email) return;
    writeSavedState(savedStateKey(user.email), {
      selectedAccountId,
      originPostcode,
      destinationCountry,
      destinationPostcode,
      packages: packages.map(({ weightKg, lengthCm, widthCm, heightCm }) => ({
        weightKg,
        lengthCm,
        widthCm,
        heightCm
      })),
      estimate
    });
  }, [user?.email, selectedAccountId, originPostcode, destinationCountry, destinationPostcode, packages, estimate]);

  // Any edit invalidates a quote that was priced against the old values.
  function clearEstimate() {
    setEstimate(null);
    setFormError("");
  }

  function buildRequest() {
    return buildRateCalculatorRequest({
      account: selectedAccount,
      originPostcode,
      destinationCountry,
      destinationPostcode,
      packages
    });
  }

  async function handleCalculate() {
    const built = buildRequest();
    if (!built.ok) {
      setEstimate(null);
      setFormError(built.error);
      return;
    }

    setFormError("");
    setEstimating(true);
    try {
      const result = await estimateRateCalculator(built.request);
      setEstimate(result.calculator);
    } catch (error) {
      setEstimate(null);
      setFormError(errorMessage(error, "Rates could not be calculated for this shipment."));
    } finally {
      setEstimating(false);
    }
  }

  async function handleCreateDraft(serviceType: RateCalculatorServiceType) {
    const built = buildRequest();
    if (!built.ok) {
      setFormError(built.error);
      return;
    }

    setFormError("");
    setCreatingService(serviceType);
    try {
      const result = await createRateCalculatorDraft({ ...built.request, serviceType });
      toast.success("Shipment draft created. Complete the details to book.");
      router.push(`/client/dpd-labels/${result.shipmentDraft._id}`);
    } catch (error) {
      toast.error(errorMessage(error, "The booking draft could not be created."));
      setCreatingService(null);
    }
  }

  if (userLoading || !user) return <ClientDashboardLoading />;

  if (contextLoading) {
    return (
      <div className="mx-auto max-w-8xl">
        <PageLoadingRegion className="text-sm font-semibold text-slate-500">
          <FiLoader className="h-4 w-4 animate-spin text-blue-900" aria-hidden="true" />
          <p>Loading your rate calculator...</p>
        </PageLoadingRegion>
      </div>
    );
  }

  if (contextError) {
    return (
      <div className="mx-auto max-w-8xl">
        <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-900">
          <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">The rate calculator is unavailable.</p>
            <p className="mt-1 text-[13px]">{contextError}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-8xl flex-col gap-4">
      <header className="portal-theme-surface rounded-xl border border-slate-200 bg-white px-4 py-4 sm:px-5">
        <h1 className="text-lg font-semibold tracking-[-0.02em] text-slate-900 sm:text-xl">
          Advanced Rate Calculator
        </h1>
        <p className="mt-1 max-w-3xl text-[13px] leading-5 text-slate-500">
          Price a multi-box international shipment on Courier and Cargo, then continue straight into
          booking with your inputs already filled in.
        </p>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <form
          className="portal-theme-surface rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCalculate();
          }}
        >
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Business account</span>
                {accounts.length > 1 ? (
                  <select
                    value={selectedAccountId}
                    onChange={(event) => {
                      setSelectedAccountId(event.target.value);
                      clearEstimate();
                    }}
                    className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-[13px] font-semibold text-slate-900 outline-none focus:border-blue-900"
                  >
                    {accounts.map((account) => (
                      <option key={account.businessAccountId} value={account.businessAccountId}>
                        {account.companyName || account.accountId}
                        {account.rateCardReady ? "" : " (rate card pending)"}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="mt-1.5 flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-[13px] font-semibold text-slate-800">
                    {selectedAccount?.companyName || selectedAccount?.accountId || "No account"}
                  </p>
                )}
              </label>

              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Origin</span>
                <div className="mt-1.5 flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3">
                  <CountryFlag code={originCountryCode} />
                  <span className="text-[13px] font-semibold text-slate-800">India</span>
                </div>
              </label>
            </div>

            {selectedAccount && !selectedAccount.rateCardReady ? (
              <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-800">
                <FiAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Booking is paused for this account until a rate card is assigned. Prices cannot be calculated yet.
              </p>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Origin postal code</span>
                <input
                  type="text"
                  value={originPostcode}
                  onChange={(event) => {
                    setOriginPostcode(event.target.value);
                    clearEstimate();
                  }}
                  placeholder="e.g. 400001"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-[13px] outline-none focus:border-blue-900"
                />
              </label>

              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Destination postal code</span>
                <input
                  type="text"
                  value={destinationPostcode}
                  onChange={(event) => {
                    setDestinationPostcode(event.target.value);
                    clearEstimate();
                  }}
                  placeholder="e.g. SW1A 1AA"
                  className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-[13px] outline-none focus:border-blue-900"
                />
              </label>
            </div>

            <CountryAutocomplete
              label="Destination country"
              value={destinationCountry}
              onChange={(value) => {
                setDestinationCountry(value);
                clearEstimate();
              }}
              placeholder="Search a country"
              compact
            />

            <div className="border-t border-slate-100 pt-5">
              <div className="mb-3 flex items-end justify-between gap-3">
                <div>
                  <h2 className="text-[13px] font-semibold text-slate-900">Packages</h2>
                  <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500">
                    Chargeable weight uses each service&apos;s volumetric divisor.
                    <InfoTooltip text={getVolumetricFormula()} />
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                  {packages.length} {packages.length === 1 ? "box" : "boxes"}
                </span>
              </div>
              <PackageEditor
                packages={packages}
                onChange={(next) => {
                  setPackages(next);
                  clearEstimate();
                }}
                actions={
                  <button
                    type="submit"
                    disabled={estimating || Boolean(creatingService)}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0D1282] px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-[#0a0e66] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  >
                    {estimating ? (
                      <>
                        <FiLoader className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Calculating...
                      </>
                    ) : (
                      "Calculate rates"
                    )}
                  </button>
                }
              />
            </div>

            {formError ? (
              <p className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700">
                <FiAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {formError}
              </p>
            ) : null}
          </div>
        </form>

        <div className="flex flex-col gap-4">
          {!estimate && !estimating ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/40 p-6 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-400 shadow-sm">
                <FiInfo className="h-4 w-4" aria-hidden="true" />
              </span>
              <p className="mt-3 text-[13px] font-semibold text-slate-800">Your quote will appear here</p>
              <p className="mt-1 max-w-xs text-[11px] leading-4 text-slate-500">
                Add the destination and package details, then calculate to compare Courier and Cargo.
              </p>
            </div>
          ) : null}

          {estimating ? (
            <div className="space-y-3" aria-hidden="true">
              {[0, 1].map((item) => (
                <div key={item} className="h-56 animate-pulse rounded-2xl border border-slate-200 bg-slate-100" />
              ))}
            </div>
          ) : null}

          {estimate ? (
            <>
              <div className="grid gap-3 xl:grid-cols-2">
                {estimate.services.map((service) => (
                  <ServiceResultCard
                    key={service.serviceType}
                    result={service}
                    onCreateDraft={(serviceType) => void handleCreateDraft(serviceType)}
                    creating={creatingService === service.serviceType}
                  />
                ))}
              </div>

              <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-3.5 sm:p-4">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-amber-500 shadow-sm">
                    <FiInfo className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-900">
                    What&apos;s not included
                  </p>
                </div>
                <ul className="mt-2.5 space-y-1.5">
                  {estimate.exclusions.map((item) => (
                    <li key={item} className="flex gap-2 text-[11px] leading-4 text-slate-600">
                      <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
