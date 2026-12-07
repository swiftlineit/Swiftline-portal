// Items the portal warns against before a shipment is booked. Kept in one place
// so the staff and client booking forms show an identical reminder.
export const prohibitedItems = [
  "Alcohol / Liquor",
  "Tobacco / Nicotine / Vape",
  "Cash / Currency",
  "Gold / Silver / Precious Metals",
  "Gems / Diamonds",
  "Arms / Ammunition / Weapons",
  "Explosives / Fireworks",
  "Flammable Items",
  "Dangerous Chemicals",
  "Poison / Toxic Material",
  "Prescription Medicines",
  "Narcotics / Drugs",
  "Live Animals",
  "Plants / Seeds",
  "Pornographic Material",
  "Counterfeit Goods",
  "Loose battery / power bank without approval",
  "Perishable fresh food",
  "Human remains / ashes without approval",
] as const;
