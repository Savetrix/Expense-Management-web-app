import type { SavetrixClient } from "./savetrixClient.js";

export const listPlans = async (client: SavetrixClient): Promise<unknown> => {
  const res = await client.api.get("/subscription/plans");
  return res.data;
};

export const getMySubscription = async (client: SavetrixClient): Promise<unknown> => {
  const res = await client.api.get("/subscription");
  return res.data;
};
