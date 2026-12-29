import type { CartItem, PosStore } from '../domain/pos'
import { inventoryRows } from '../domain/inventory'

/** UI recognition only. The Worker independently validates the reserved marker. */
export const OPENING_STOCK_PREFIX = '[SALDO AWAL] '
export const hasOpeningStock = (store: PosStore, ingredientId: string): boolean =>
  store.stockMovements.some(movement => movement.ingredientId === ingredientId &&
    movement.type === 'adjustment' && movement.note.startsWith(OPENING_STOCK_PREFIX) &&
    Number.isFinite(movement.qty) && movement.qty >= 0 && movement.totalCost === 0)

export function missingOpeningIngredients(store: PosStore, items: Pick<CartItem,'id'>[]): string[] {
  const needed = new Set<string>()
  for (const item of items) {
    const menu = store.menus.find(entry => entry.id === item.id)
    for (const line of menu?.recipe ?? []) if (!hasOpeningStock(store, line.ingredientId)) needed.add(line.ingredientId)
  }
  return [...needed].map(id => store.ingredients.find(ingredient => ingredient.id === id)?.name ?? 'Bahan tidak ditemukan')
}

/** A food menu cannot be treated as zero cost because its recipe is empty. */
export function hasCompleteRecipe(store:PosStore,recipe:PosStore['menus'][number]['recipe']):boolean {
 return recipe.length>0&&recipe.every(line=>Number.isFinite(line.qty)&&line.qty>0&&store.ingredients.some(ingredient=>ingredient.id===line.ingredientId&&Number.isFinite(ingredient.costPerUnit)&&ingredient.costPerUnit>=0))
}
export function incompleteRecipeMenus(store:PosStore,items:Pick<CartItem,'id'>[]):string[]{
 return [...new Set(items.map(item=>item.id))].flatMap(id=>{const menu=store.menus.find(entry=>entry.id===id);return !menu||!hasCompleteRecipe(store,menu.recipe)?[menu?.name??'Menu tidak ditemukan']:[]})
}

/** Production checkout preflight. The server repeats this against latest committed
 * rows and protects the same revision atomically. Do not use this to reserve stock. */
export function insufficientStockIngredients(store:PosStore,items:Pick<CartItem,'id'|'qty'>[]):string[]{
 const demand=new Map<string,number>()
 for(const item of items){
  const menu=store.menus.find(m=>m.id===item.id)
  for(const line of menu?.recipe??[])demand.set(line.ingredientId,(demand.get(line.ingredientId)??0)+line.qty*item.qty)
 }
 return inventoryRows(store.ingredients,store.menus,store.transactions,store.stockMovements)
  .filter(row=>demand.has(row.ingredientId)&&hasOpeningStock(store,row.ingredientId)&&(demand.get(row.ingredientId)??0)-row.stock>1e-6)
  .map(row=>row.name)
}
