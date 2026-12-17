// NONE data source: nothing is stored. The mutation exists so AppSync can fan the notice out to subscribers.
export function request() {
  return {};
}

export function response(ctx) {
  return ctx.arguments;
}
