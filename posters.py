from pathlib import Path
from PIL import Image, ImageDraw, ImageOps,ImageEnhance
from frames import films
from assets import out
import re,subprocess as sp
for k in films:
 f=Path('media/'+k+'-logo.png');txt=Path(k+'.html').read_text();logo=re.search(r'https://[^" ]+/files/public/logo/[^" ]+\.(png|webp)',txt)[0]
 if not f.exists():sp.run(['curl','-fsSL','--max-time','20',logo,'-o',str(f)],check=True)
 mark=Image.open(f).convert('RGBA');mark=mark.crop(mark.getbbox());mark.thumbnail((276,110))
 x={'spring':.67,'charge':.73,'sing':.70,'sprite':.735,'hero':.55,'coffee':.71,'wing':.53,'cosmos':.945}[k]
 im=Image.open(out/(k+'.jpg')); im=ImageOps.fit(im,(360,505),centering=(x,.5)); im=ImageEnhance.Color(im).enhance(1.22);im=ImageEnhance.Brightness(im).enhance(1.12)
 grad=Image.new('L',(1,505));grad.putdata([int(218*max(0,(i-260)/245)**1.3) for i in range(505)]);im.paste((5,7,11),mask=grad.resize(im.size));im.paste(mark,((360-mark.width)//2,424-mark.height//2),mark);im.save(out/(k+'-p.jpg'),quality=92)
 print(k,mark.size,flush=True)
