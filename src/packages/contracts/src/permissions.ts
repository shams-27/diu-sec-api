export const ROLES = ["SUPER_ADMIN", "GENERAL_SECRETARY", "WING_LEAD", "PUBLICATION_EDITOR"] as const;

export type Role = (typeof ROLES)[number];
