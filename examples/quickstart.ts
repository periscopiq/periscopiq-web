import { flush, init, view, type InitOptions } from "@periscopiq/web";

export async function sendFirstEvent(options: InitOptions): Promise<void> {
  init(options);
  view("quickstart_home");
  await flush();
}
