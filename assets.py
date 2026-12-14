from pathlib import Path
import subprocess as sp
import re,shutil
from PIL import Image, ImageDraw
from library import get
from frames import films
here=Path('media');out=Path('Luma/Web/media')
paths=dict(zip(films,'spring singularity wing-it charge coffee-run sprite-fright hero cosmos-laundromat'.split()))
def covers():
 sheet=Image.new('RGB',(1100,900),'black');d=ImageDraw.Draw(sheet)
 for i,k in enumerate(films):
  try:
   html=get('https://studio.blender.org/projects/'+paths[k]+'/',k+'.html')
   src=re.findall(r'https://studio.blender.org/files/public/header/project/[^\)\'\"\s]+',html)[0];file=here/(k+'.png')
   if not file.exists():sp.run(['curl','-fsSL','-m','28',src,'-o',str(file)],check=True)
   im=Image.open(file).convert('RGB');print(k,im.size,src,flush=True);im.thumbnail((1650,980));im.save(out/(k+'.jpg'),quality=91,optimize=True)
   im.thumbnail((540,196)); x=(i%2)*550;y=(i//2)*225;sheet.paste(im,(x,y));d.text((x+15,y+199),k)
  except Exception as e:print(e,flush=True)
 sheet.save('/var/minis/workspace/header-sheet.jpg',quality=89)

def convert():
 d={'spring':54,'sing':94,'wing':70,'charge':88,'coffee':33,'sprite':72,'hero':48,'cosmos':232}
 for k,start in d.items():
  target=str(out/(k+'.mp4'))
  if Path(target).exists():continue
  if k=='spring' and 'progress=end' in Path('enc.progress').read_text():shutil.copy('media/test.mp4',target);continue
  cmd=['ffmpeg','-nostdin','-v','error','-ss',str(start),'-noaccurate_seek','-threads','2','-i','media/'+k+'.webm','-filter_threads','1','-t','20','-vf','scale=640:-2,fps=24,format=yuv420p','-c:v','libx264','-preset','ultrafast','-crf','23','-threads','2','-c:a','aac','-b:a','80k','-movflags','+faststart','-progress',k+'.progress','-y',target]
  print(k,sp.run(cmd).returncode,flush=True)
if __name__=='__main__':
 import sys
 if 'art' in sys.argv:covers()
 else:convert()
