import type {ModelState} from '../physio/fields';

// The marks use the same electrical fronts as the ECG. Chamber tension
// follows later, so the upper and lower chamber motions can be compared.
const path=[
  ['Pacemaker','SA node',['sa']],
  ['Upper chambers','Atria',['ra','la']],
  ['Brief delay','AV node',['av']],
  ['Conducting bundle','His & branches',['his','rightBundle','leftBundle']],
  ['Fast fibres','Purkinje',['purkinje']],
  ['Lower chambers','Ventricles',['septum','apex','lv','rv','base']],
] as const;
export const cardiacPath='<ol id="cardiac-path" aria-label="Electrical signal in the heart">'+
  path.map(([plain,term])=>'<li><i></i>'+plain+'<small>'+term+'</small></li>').join('')+'</ol>';

export function activatePath(root:HTMLElement){
  const rows=root.querySelectorAll('#cardiac-path li');
  return (s?:ModelState)=>{
    const recruitment=s?.heart.activation;
    rows.forEach((row,i)=>{
      const active=!!s?.alive&&!!recruitment&&path[i][2].some(site=>recruitment[site]>.12);
      row.classList.toggle('active',active);
    });
  };
}
