export interface Food {
  id:string; label:string; portion:number; fluid?:boolean;
  // g / 100 g edible portion. Carbohydrate by difference includes fibre.
  carb:number; protein:number; fat:number; fibre:number; water:number; ndb?:string;
}
// USDA National Nutrient Database for Standard Reference SR27/28, keyed by NDB number.
// Portions are editable simulation inputs. Drinks use 1 g/mL except milk and juice.
export const foods:Food[]=[
  {id:'apple',label:'Apple with skin',portion:182,carb:13.81,protein:.26,fat:.17,fibre:2.4,water:85.56,ndb:'09003'},
  {id:'banana',label:'Banana',portion:118,carb:22.84,protein:1.09,fat:.33,fibre:2.6,water:74.91,ndb:'09040'},
  {id:'rice',label:'Cooked white rice',portion:158,carb:28.17,protein:2.69,fat:.28,fibre:.4,water:68.44,ndb:'20445'},
  {id:'chicken',label:'Roast chicken breast',portion:100,carb:0,protein:31.02,fat:3.57,fibre:0,water:65.26,ndb:'05064'},
  {id:'milk',label:'Whole milk',fluid:true,portion:240,carb:4.8,protein:3.15,fat:3.25,fibre:0,water:88.13,ndb:'01077'},
  {id:'orange_juice',label:'Orange juice',fluid:true,portion:240,carb:10.4,protein:.7,fat:.2,fibre:.2,water:88.30,ndb:'09206'},
  {id:'water',label:'Water',fluid:true,portion:250,carb:0,protein:0,fat:0,fibre:0,water:100},
  {id:'glucose',label:'Glucose in water',portion:75,carb:100,protein:0,fat:0,fibre:0,water:0},
];

export function nutrients(food:Food,amount:number) {
  const factor=amount*(food.id==='milk'?1.03:food.id==='orange_juice'?1.04:1)/100;
  return [(food.carb-food.fibre)*factor,food.protein*factor,food.fat*factor,
    food.id==='glucose'?amount*250/75:food.water*factor,food.fibre*factor];
}