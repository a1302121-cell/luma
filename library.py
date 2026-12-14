from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess as sp, re,sys

def get(url, out):
 if not Path(out).exists():
  sp.run(['curl','-LfSs','--max-time','30',url,'-o',out],check=True)
 return Path(out).read_text()

def urls(t,pattern): return sorted(set(re.findall(pattern,t)))

def cat(u):
 try:
  name=u.split(':',1)[1].split('_')[0];txt=get('https://commons.wikimedia.org'+u,'source/'+name+'.cat');print(name, urls(txt,r'href="/wiki/File:([^#"]+?\.(?:webm|ogv|mp4))')[:10],flush=True)
 except Exception as e:print(str(e))

def movie(pair):
 name,file=pair.split('=',1)
 txt=get('https://commons.wikimedia.org/wiki/File:'+file,'source/'+name+'.wiki');links=urls(txt,r'https://upload.wikimedia.org/[^" <>]+\.(?:webm|mp4|ogv)'); trans=[link for link in links if '.480p.vp9.' in link] or [link for link in links if '.360p.' in link]; print(name,urls(txt,'https://creativecommons.org/licenses/([^" <]+)')[:4],(trans or links)[:1],flush=True)
 if trans:
  Path('source/'+name+'.url').write_text(trans[0]); target=Path('media/'+name+'.webm');
  if not target.exists():sp.run(['curl','-LfSs','-m','150',trans[0],'-o',str(target)],check=True)

if __name__=='__main__':
 with ThreadPoolExecutor(4) as workers:
  if len(sys.argv)==1:list(workers.map(cat,[x for x in urls(Path('w4.html').read_text(),r'href="(/wiki/Category:[^"#]+)') if re.search(r'Sintel|Bunny|Fright|WING|Agent|Coffee|Singularity|SINGULARITY|Charge|Tears|Cosmos|Hero|Dweebs',x)]))
  else:list(workers.map(movie,sys.argv[1:]))
