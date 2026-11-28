import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {findMapControls,recognize} from '/proof/scripts/capture-map-controls.mjs';
const base='/proof/results/source-inspector/controls.png';
const records=[];
for (const [name,resize,shiftX,shiftY] of [['original',100,0,0],['moved',100,160,100],['scaled-moved',125,60,140]]) {
 const image=`/proof/results/ocr-${name}.png`;
 const ocr=`/proof/results/ocr-${name}-input.png`;
 execFileSync('convert',[base,'-resize',`${resize}%`,'-background','#0b1729','-gravity','NorthWest','-splice',`${shiftX}x${shiftY}`,image]);
 const target=findMapControls(recognize(image,`/proof/results/ocr-${name}`));const x=Math.round(target.x/4),y=Math.round(target.y/4);
 // These bounds are the visible Modules button in the original 1280x850 frame.
 const rect=[776*resize/100+shiftX,172*resize/100+shiftY,837*resize/100+shiftX,187*resize/100+shiftY];
 assert(x>rect[0]&&x<rect[2]&&y>rect[1]&&y<rect[3],`${name}: ${x},${y} outside Modules ${rect}`);
 const oldClickHits=805>rect[0]&&805<rect[2]&&180>rect[1]&&180<rect[3];
 if(name!=='original')assert.equal(oldClickHits,false);
 records.push({case:name,point:[x,y],expected_button:rect,old_fixed_click_hits:oldClickHits});
}
writeFileSync('/proof/results/ocr-layout-cases.json',JSON.stringify(records,null,2)+'\n');
console.log('Real-frame OCR passed at original, moved, and scaled/moved positions. The old fixed click misses both moved cases.');
