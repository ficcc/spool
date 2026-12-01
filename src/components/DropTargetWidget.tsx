import React, { useRef, useState } from 'react';
import { ArrowDownToLine, X } from 'lucide-react';

interface DropTargetWidgetProps {
  onDropUrl: (url: string) => void;
  onClose: () => void;
}

export const DropTargetWidget: React.FC<DropTargetWidgetProps> = ({ onDropUrl, onClose }) => {
  const [pos, setPos] = useState({ x: 24, y: 88 });
  const [draggingOver, setDraggingOver] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const handleMouseDown = (e: React.MouseEvent) => {
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
    };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      setPos({
        x: Math.max(8, dragRef.current.origX + (ev.clientX - dragRef.current.startX)),
        y: Math.max(8, dragRef.current.origY + (ev.clientY - dragRef.current.startY)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      style={{ right: pos.x, bottom: pos.y }}
      onMouseDown={handleMouseDown}
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingOver(false);
        const uri = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
        if (uri && uri.trim()) {
          onDropUrl(uri.trim().split(/\r?\n/)[0]);
        }
      }}
      title="StreamPulse drop target. Drop web links to download here."
      className={`fixed z-40 w-24 h-24 rounded-xl border-2 shadow-2xl cursor-move select-none flex flex-col items-center justify-center p-2 text-center transition-colors ${
        draggingOver
          ? 'border-emerald-400 bg-emerald-600 text-white scale-105'
          : 'border-sky-400/70 bg-gradient-to-br from-sky-600 to-blue-800 text-white'
      }`}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="absolute top-1 right-1 p-0.5 rounded hover:bg-white/20"
        title="Hide drop target"
      >
        <X className="w-3 h-3" />
      </button>
      <ArrowDownToLine className="w-6 h-6 mb-1" />
      <span className="text-[10px] font-semibold leading-tight">Drop links here</span>
    </div>
  );
};
