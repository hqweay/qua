const e={token(n){return n.match("%%")?(n.skipToEnd(),"comment"):(n.next(),null)}};export{e as mermaidParser};
