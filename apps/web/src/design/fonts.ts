// 配る書体（DK-0087）。Fontsource の CSS を、組み立てのときに、要る分だけに絞る（scripts/fonts.ts）。
// 書体のファイルは、サイトと同じ所から配る。ブラウザは、画面に出た字の入っているファイルだけを取りに行く（unicode-range）。
// 太さを足す・替えるときは、ファイルの数と大きさを測り直し、DK-0087 を直す。
import '@fontsource/zen-kaku-gothic-new/400.css';
import '@fontsource/zen-kaku-gothic-new/700.css';
import '@fontsource/zen-kaku-gothic-new/900.css';
import '@fontsource/bebas-neue/400.css';
import '@fontsource-variable/space-grotesk/wght.css';
import '@fontsource/rakkas/400.css';
import '@fontsource/noto-sans-jp/500.css';
import '@fontsource/noto-sans-jp/700.css';
