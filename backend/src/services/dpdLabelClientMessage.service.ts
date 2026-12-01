/**
 * Customer-safe wording for a DPD label failure.
 *
 * Carrier responses are written for operations: they can name the carrier
 * company, describe account limits, or expose portal configuration keys. None of
 * that belongs in a customer-facing response, so the provider's own message is
 * used only to classify the failure and is never echoed back.
 */

const DPD_LABEL_UNAVAILABLE_MESSAGE =
  "No shipment was created because a DPD label could not be generated. Any payment taken for this attempt will be refunded. You can try again, or create the shipment without a DPD label.";

// A carrier account limit is a temporary operational problem, so it gets shorter
// copy than a generic failure while still keeping the no-label alternative.
const DPD_LABEL_BALANCE_MESSAGE =
  "DPD label creation is temporarily unavailable. You can still create this shipment without a DPD label.";

/**
 * True when the provider refused because its own account cannot fund a label.
 * Matching happens on the provider text, but only the resulting boolean leaves
 * this module.
 */
function isCarrierBalanceFailure(providerMessage: string) {
  return /(?:credit\s+limit.*(?:reach|exceed|insufficient|not\s+enough|low)|(?:insufficient|not\s+enough|low|no).*(?:credit|balance|funds)|(?:credit|balance|funds).*(?:insufficient|not\s+enough|low|unavailable))/i.test(providerMessage);
}

export function clientDpdLabelFailureMessage(error: {
  message?: string;
  carrierErrors?: string[];
}): string {
  const providerMessage = [error.message ?? "", ...(error.carrierErrors ?? [])].join(" ");
  return isCarrierBalanceFailure(providerMessage)
    ? DPD_LABEL_BALANCE_MESSAGE
    : DPD_LABEL_UNAVAILABLE_MESSAGE;
}
