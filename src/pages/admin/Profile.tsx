import { useEffect, useState, type FormEvent } from 'react';
import { Camera, Mail, MapPin, Phone, ShieldCheck, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { initials } from '@/components/shell/UserMenu';
import { publicFileUrl, uploadAttachment } from '@/features/drive/attachments';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';

// This table is introduced by the profile migration before generated types are refreshed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export default function AdminProfilePage() {
  const { user, refetch } = useAuth();
  const [name, setName] = useState(user?.fullName ?? '');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState(user?.avatarUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    let active = true;
    setName(user.fullName);
    setAvatar(user.avatarUrl ?? '');
    void db.from('admin_profile_details').select('phone, location, bio').eq('user_id', user.id).maybeSingle()
      .then(({ data, error }: { data: { phone: string; location: string; bio: string } | null; error: Error | null }) => {
        if (!active) return;
        if (error) toast.error(error.message);
        else { setPhone(data?.phone ?? ''); setLocation(data?.location ?? ''); setBio(data?.bio ?? ''); }
        setLoading(false);
      });
    return () => { active = false; };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!user || !name.trim() || busy) return;
    setBusy(true);
    try {
      const { error: profileError } = await supabase.from('profiles').update({ full_name: name.trim() }).eq('id', user.id);
      if (profileError) throw profileError;
      const { error } = await db.from('admin_profile_details').upsert({ user_id: user.id, phone: phone.trim(), location: location.trim(), bio: bio.trim(), updated_at: new Date().toISOString() });
      if (error) throw error;
      await refetch();
      toast.success('Profile updated');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save profile'); }
    finally { setBusy(false); }
  };

  const upload = async (file?: File) => {
    if (!file || !user) return;
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) { toast.error('Choose an image under 5 MB'); return; }
    setBusy(true);
    try {
      const url = publicFileUrl(await uploadAttachment(file, { kind: 'avatar', scopeId: user.id }));
      const { error } = await supabase.from('profiles').update({ avatar_url: url }).eq('id', user.id);
      if (error) throw error;
      setAvatar(url);
      await refetch();
      toast.success('Profile photo updated');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not upload photo'); }
    finally { setBusy(false); }
  };

  if (!user) return null;
  return <div className="mx-auto max-w-4xl space-y-6 p-5 md:p-8">
    <div><h1 className="text-3xl font-display font-bold">Your profile</h1><p className="mt-1 text-sm text-muted-foreground">Keep your details current for the people you work with.</p></div>
    <Card className="overflow-hidden"><div className="h-24 bg-gradient-to-r from-primary/20 via-primary/10 to-transparent" /><CardContent className="-mt-10 flex flex-col gap-4 pb-6 sm:flex-row sm:items-end">
      <div className="relative w-fit"><Avatar className="h-24 w-24 border-4 border-background shadow-md">{avatar ? <AvatarImage src={avatar} alt={user.fullName} /> : null}<AvatarFallback className="text-2xl">{initials(name)}</AvatarFallback></Avatar><label className="absolute -bottom-1 -right-1 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground shadow focus-within:ring-2 focus-within:ring-ring" aria-label="Upload profile photo"><Camera className="h-4 w-4" /><input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label></div>
      <div className="min-w-0 flex-1"><p className="text-xl font-semibold">{name || user.fullName}</p><p className="flex items-center gap-1 text-sm text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Administrator</p></div>
    </CardContent></Card>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><UserRound className="h-5 w-5" /> Personal details</CardTitle><CardDescription>Your name and photo appear across Flow.</CardDescription></CardHeader><CardContent>
      <form onSubmit={(event) => void save(event)} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="admin-name">Full name</Label><Input id="admin-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} required /></div><div className="space-y-2"><Label htmlFor="admin-email"><Mail className="mr-1 inline h-3.5 w-3.5" /> Email</Label><Input id="admin-email" value={user.email} readOnly className="bg-muted/40" /></div></div>
        <div className="grid gap-5 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="admin-phone"><Phone className="mr-1 inline h-3.5 w-3.5" /> Phone</Label><Input id="admin-phone" type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} placeholder="Your phone number" /></div><div className="space-y-2"><Label htmlFor="admin-location"><MapPin className="mr-1 inline h-3.5 w-3.5" /> Location</Label><Input id="admin-location" value={location} maxLength={100} onChange={(e) => setLocation(e.target.value)} placeholder="City or office" /></div></div>
        <div className="space-y-2"><Label htmlFor="admin-bio">About you</Label><Textarea id="admin-bio" value={bio} maxLength={500} rows={4} onChange={(e) => setBio(e.target.value)} placeholder="What should your teammates know?" /><p className="text-right text-xs text-muted-foreground">{bio.length}/500</p></div>
        <Button type="submit" disabled={loading || busy || !name.trim()}>{busy ? 'Saving…' : 'Save profile'}</Button>
      </form>
    </CardContent></Card>
  </div>;
}
