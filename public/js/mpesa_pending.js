// Compatibility shim for old cached templates: never poll, redirect or show success.
function pollMpesaPayment() {
  const box = document.getElementById("statusBox");
  if (box) {
    box.className = "alert alert-warning";
    box.textContent = "M-Pesa verification unavailable; no payment confirmed. Reconcile the merchant account before collecting again.";
  }
  const back = document.getElementById("backLink");
  if (back) back.style.display = "inline";
}
