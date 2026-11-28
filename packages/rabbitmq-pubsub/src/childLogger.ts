/** PUBSUB_LOGGING=1 | true | yes turns the message log on. Anything else -
    "false" and "0" included - is off: a non-empty "false" used to turn it ON,
    and every message (sign-in tokens in them) was printed in production. */
export const pubsubLogging = () =>
  /^(1|true|yes|on)$/i.test(String(process.env.PUBSUB_LOGGING ?? '').trim());

export function createChildLogger(logger: Logger, className: string) {
  return {
    trace: (...message: any[]) => pubsubLogging() && console.log(...message),
    error: (...message: any[]) => pubsubLogging() && console.error(...message),
    debug: (...message: any[]) => pubsubLogging() && console.log(...message),
  };
}

export interface Logger {
  trace: (...m: any[]) => void;
  error: (...m: any[]) => void;
  debug: (...m: any[]) => void;
}
