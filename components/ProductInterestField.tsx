import { Field, Input } from '@/components/ui/Field';
import { productFieldAdvice } from '@/lib/product-filter';

// Orientação apenas. O texto que a pessoa digitou segue para a mesma ficha.
export function ProductInterestField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Produto de interesse" htmlFor="produto">
      <Input
        id="produto"
        aria-describedby="produto-orientacao"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Código ou nome do produto"
      />
      <p id="produto-orientacao" aria-live="polite" aria-atomic="true" className="mt-1 text-xs leading-relaxed text-muted">
        {productFieldAdvice(value)}
      </p>
    </Field>
  );
}
