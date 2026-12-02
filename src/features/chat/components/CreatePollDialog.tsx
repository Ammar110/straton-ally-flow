import { useState, type FormEvent } from 'react';
import { BarChart3, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCreatePoll } from '../polls';

export function CreatePollDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const create = useCreatePoll(channelId);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multipleChoice, setMultipleChoice] = useState(false);
  const [duration, setDuration] = useState('none');
  const valid = question.trim().length > 0 && options.length >= 2 && options.every((option) => option.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || create.isPending) return;
    const closesAt = duration === 'none' ? null : new Date(Date.now() + Number(duration) * 60 * 60 * 1000).toISOString();
    try {
      await create.mutateAsync({ question: question.trim(), options: options.map((option) => option.trim()), multipleChoice, closesAt });
      toast.success('Poll posted'); onClose();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create poll'); }
  };
  return <Dialog open onOpenChange={(open) => !open && onClose()}><DialogContent className="sm:max-w-[500px]">
    <DialogHeader><DialogTitle className="flex items-center gap-2"><BarChart3 className="h-5 w-5 text-primary" /> Create a poll</DialogTitle><DialogDescription>Ask the conversation and watch the results as people vote.</DialogDescription></DialogHeader>
    <form onSubmit={(event) => void submit(event)} className="space-y-5">
      <div className="space-y-2"><Label htmlFor="poll-question">Question</Label><Input id="poll-question" autoFocus maxLength={300} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="What should we decide?" /></div>
      <div className="space-y-2"><Label>Options</Label>{options.map((option, index) => <div key={index} className="flex gap-2"><Input aria-label={`Option ${index + 1}`} maxLength={120} value={option} onChange={(event) => setOptions((current) => current.map((item, position) => position === index ? event.target.value : item))} placeholder={`Option ${index + 1}`} />{options.length > 2 ? <Button type="button" size="icon" variant="ghost" aria-label={`Remove option ${index + 1}`} onClick={() => setOptions((current) => current.filter((_, position) => position !== index))}><Trash2 className="h-4 w-4" /></Button> : null}</div>)}{options.length < 10 ? <Button type="button" size="sm" variant="ghost" onClick={() => setOptions((current) => [...current, ''])}><Plus className="mr-1 h-4 w-4" /> Add option</Button> : null}</div>
      <div className="flex items-center justify-between rounded-lg border p-3"><div><Label htmlFor="poll-multiple">Allow multiple choices</Label><p className="text-xs text-muted-foreground">People can select more than one option.</p></div><Switch id="poll-multiple" checked={multipleChoice} onCheckedChange={setMultipleChoice} /></div>
      <div className="space-y-2"><Label htmlFor="poll-duration">Close poll</Label><select id="poll-duration" value={duration} onChange={(event) => setDuration(event.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"><option value="none">Never</option><option value="24">After 1 day</option><option value="168">After 1 week</option></select></div>
      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!valid || create.isPending}>{create.isPending ? 'Posting…' : 'Post poll'}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
