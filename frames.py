from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
import subprocess as sp, json, sys
films=['spring','sing','wing','charge','coffee','sprite','hero','cosmos']
if __name__=='__main__':
 for key in films:
  src='media/'+key+'.webm'
  dur=float(sp.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',src]))
  target='source/'+key+'.jpg'
  if not Path(target).exists():
   sp.run(['ffmpeg','-v','error','-threads','2','-skip_frame','nokey','-i',src,'-vf',f'fps=1/{dur/15},scale=232:100,tile=5x3:padding=1:color=black','-frames:v','1','-q:v','3','-y',target],check=True)
  print(key,dur,flush=True)
 for p in [0,4]:
  sheet=Image.new('RGB',(1164,328*4),'black');d=ImageDraw.Draw(sheet)
  for j,name in enumerate(films[p:p+4]):
   sheet.paste(Image.open('source/'+name+'.jpg'),(0,328*j+22)); d.text((6,328*j+3),name,fill='white')
  sheet.save('/var/minis/workspace/contact%d.jpg'%p,quality=85)
