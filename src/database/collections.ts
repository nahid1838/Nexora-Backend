import type { Db } from "mongodb";
import type { Category, Order, Product, Review, SellerApplication, User } from "./types.js";

// Better Auth will map its user model to this same users collection in Phase 04.
// Its internal models belong to the adapter and are not created here.
export function collections(db: Db) {
  return {
    users: db.collection<User>("users"),
    categories: db.collection<Category>("categories"),
    products: db.collection<Product>("products", { promoteLongs: false }),
    sellerApplications: db.collection<SellerApplication>("sellerApplications"),
    orders: db.collection<Order>("orders", { promoteLongs: false }),
    reviews: db.collection<Review>("reviews"),
  };
}

export type Marketplace = ReturnType<typeof collections>;
export type CollectionName = keyof Marketplace;
