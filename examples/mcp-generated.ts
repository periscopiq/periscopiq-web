import { event, feature, init, value, view } from "@periscopiq/web";

init({
  appId: "app_12345678",
  ingestKey: "YOUR_PUBLIC_INGEST_KEY",
  appVersion: "1.0.0",
  environment: "debug",
});

view("checkout");
feature("new_checkout");
event("purchase_completed");
value("checkout_total", 0);
